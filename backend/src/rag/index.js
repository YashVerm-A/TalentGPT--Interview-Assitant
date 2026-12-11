/**
 * RAG facade.
 *
 * RAG_MODE=python  -> try FastAPI/FAISS first, fall back to the JS index.
 * RAG_MODE=js      -> never touch the Python service.
 *
 * When Python ingestion succeeds we also mirror the text into the JS index as
 * a hot backup, so a mid-session Python outage never breaks retrieval.
 */
import { JsFallbackIndex } from './jsFallbackIndex.js';
import { PythonRagClient } from './pythonClient.js';

export function createRagService({ config, logger }) {
  const js = new JsFallbackIndex({ baseDir: config.indexDir });
  const python = new PythonRagClient({
    baseUrl: config.ragServiceUrl,
    timeoutMs: config.ragTimeoutMs
  });
  const usePython = config.ragMode === 'python';

  async function ingest(userId, text) {
    if (usePython) {
      try {
        const result = await python.ingest(userId, text);
        try {
          await js.ingest(userId, text);
        } catch (error) {
          logger.warn('JS RAG backup ingest failed', { error: error.message });
        }
        return { ...result, backend: 'python-faiss' };
      } catch (error) {
        logger.warn('Python RAG ingest unavailable; using JS fallback', { error: error.message });
      }
    }
    return js.ingest(userId, text);
  }

  async function search(userId, query, topK = 4) {
    if (usePython) {
      try {
        const result = await python.search(userId, query, topK);
        if (result.chunks?.length) return { ...result, backend: 'python-faiss' };
        // No semantic hits from Python — the JS tokenizer may still find a match.
        const fallback = await js.search(userId, query, topK);
        return fallback.chunks.length ? fallback : { ...result, backend: 'python-faiss' };
      } catch (error) {
        logger.warn('Python RAG search unavailable; using JS fallback', { error: error.message });
      }
    }
    return js.search(userId, query, topK);
  }

  async function remove(userId) {
    const deletions = [js.delete(userId)];
    if (usePython) deletions.push(python.delete(userId));
    const results = await Promise.allSettled(deletions);
    return {
      deleted: results.some((result) => result.status === 'fulfilled'),
      results: results.map((result) => (result.status === 'fulfilled' ? 'ok' : 'failed'))
    };
  }

  async function health() {
    let pythonHealth = null;
    if (usePython) {
      try {
        pythonHealth = await python.health();
      } catch (error) {
        pythonHealth = { ok: false, error: error.message };
      }
    }
    return {
      ok: usePython ? pythonHealth?.status === 'ok' || pythonHealth?.ok === true : true,
      mode: config.ragMode,
      python: pythonHealth,
      js: await js.health()
    };
  }

  return { ingest, search, delete: remove, health };
}
