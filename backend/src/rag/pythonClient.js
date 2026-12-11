/**
 * Thin client for the Python FastAPI RAG service.
 * Every call has a hard timeout; non-2xx responses become errors so the
 * facade can fall back to the JS index.
 */
export class PythonRagClient {
  constructor({ baseUrl, timeoutMs = 15_000, fetchImpl = globalThis.fetch } = {}) {
    if (!baseUrl) throw new Error('PythonRagClient requires a baseUrl');
    if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
  }

  async request(path, { method = 'GET', body, timeoutMs = this.timeoutMs } = {}) {
    const controller = new AbortController();
    const timer =
      timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('RAG request timed out')), timeoutMs) : null;
    try {
      const response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      const raw = await response.text();
      if (!response.ok) {
        throw new Error(`RAG service ${response.status}: ${raw.slice(0, 300)}`);
      }
      return raw ? JSON.parse(raw) : {};
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async ingest(userId, text) {
    const result = await this.request('/ingest', {
      method: 'POST',
      body: { user_id: userId, text }
    });
    return { ...result, backend: 'python-faiss' };
  }

  async search(userId, query, topK = 4) {
    const result = await this.request('/search', {
      method: 'POST',
      body: { user_id: userId, query, top_k: topK }
    });
    return { ...result, backend: 'python-faiss' };
  }

  async delete(userId) {
    const result = await this.request(`/index/${encodeURIComponent(userId)}`, { method: 'DELETE' });
    return { ...result, backend: 'python-faiss' };
  }

  async health() {
    const result = await this.request('/health', { timeoutMs: Math.min(this.timeoutMs || 2500, 2500) });
    return { ...result, backend: 'python-faiss' };
  }
}
