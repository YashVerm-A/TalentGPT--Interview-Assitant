import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {
  buildTfidfIndex,
  chunkText,
  JsFallbackIndex,
  searchTfidf
} from '../src/rag/jsFallbackIndex.js';
import { PythonRagClient } from '../src/rag/pythonClient.js';
import { createTestEnv, readFixture } from './helpers.js';

test('chunkText respects size and overlap', () => {
  const short = chunkText('hello world');
  assert.deepEqual(short, ['hello world']);

  const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
  const chunks = chunkText(words.join(' '), { chunkSize: 100, overlap: 20 });
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.split(' ').length <= 100);
  const first = chunks[0].split(' ');
  const second = chunks[1].split(' ');
  assert.deepEqual(first.slice(-20), second.slice(0, 20));
});

test('TF-IDF search ranks the relevant chunk first', () => {
  const chunks = [
    'Python backend engineer built REST APIs with PostgreSQL and Redis.',
    'Graphic designer skilled in branding, typography and illustration.',
    'Data scientist used machine learning and statistics for forecasting.'
  ];
  const index = buildTfidfIndex(chunks);
  const results = searchTfidf(index, 'Python PostgreSQL API', 3);
  assert.ok(results.length >= 1);
  assert.equal(results[0].index, 0);
  assert.ok(results[0].score > 0);
  assert.deepEqual(searchTfidf(index, 'zebra quantum'), []);
});

test('TF-IDF retrieval keeps resume content words such as experience', () => {
  const index = buildTfidfIndex([
    'Experience leading backend projects with measurable impact on latency.',
    'Graphic design portfolio with typography and branding.'
  ]);
  const results = searchTfidf(index, 'projects experience impact', 2);
  assert.equal(results[0].index, 0);
  assert.ok(results[0].score > 0);
});

test('JS fallback index persists and deletes per-user indexes', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const baseDir = path.join(env.dataDir, 'js-index-test');
  const first = new JsFallbackIndex({ baseDir });
  const ingested = await first.ingest('user-1', readFixture('sample-resume.txt'));
  assert.ok(ingested.chunks >= 1);

  const second = new JsFallbackIndex({ baseDir });
  const result = await second.search('user-1', 'Python latency', 3);
  assert.equal(result.backend, 'js-tfidf');
  assert.ok(result.chunks.length >= 1);
  assert.match(result.chunks[0].text, /Python|latency/i);

  await second.delete('user-1');
  const after = await new JsFallbackIndex({ baseDir }).search('user-1', 'Python', 3);
  assert.deepEqual(after.chunks, []);
});

test('Python client sends the expected requests and surfaces errors', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/fail')) {
      return new Response('boom', { status: 500 });
    }
    if (url.endsWith('/search')) {
      return new Response(
        JSON.stringify({ chunks: [{ index: 0, text: 'Python', score: 0.9 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ chunks: 2, dimensions: 10 }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const client = new PythonRagClient({ baseUrl: 'http://rag.test', timeoutMs: 500, fetchImpl });

  const ingested = await client.ingest('user-1', 'resume text');
  assert.equal(ingested.backend, 'python-faiss');
  assert.equal(JSON.parse(calls[0].options.body).user_id, 'user-1');

  const searched = await client.search('user-1', 'Python', 2);
  assert.equal(searched.chunks[0].text, 'Python');
  assert.equal(JSON.parse(calls[1].options.body).top_k, 2);

  await assert.rejects(() => client.request('/fail', { method: 'POST', body: {} }), /RAG service 500/);
});

test('Python client times out hung requests', async () => {
  const fetchImpl = (url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason));
    });
  const client = new PythonRagClient({ baseUrl: 'http://rag.test', timeoutMs: 25, fetchImpl });
  await assert.rejects(() => client.health(), /timed out/i);
});

test('RAG facade reports a healthy Python service as ok', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', backend: 'python-faiss' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const env = createTestEnv({
    RAG_MODE: 'python',
    RAG_SERVICE_URL: `http://127.0.0.1:${port}`,
    RAG_TIMEOUT_MS: '1000'
  });
  t.after(env.cleanup);

  const health = await env.rag.health();
  assert.equal(health.ok, true);
  assert.equal(health.python.status, 'ok');
  assert.equal(health.js.ok, true);
});

test('RAG facade falls back to JS when Python is unreachable', async (t) => {
  const env = createTestEnv({
    RAG_MODE: 'python',
    RAG_SERVICE_URL: 'http://127.0.0.1:1',
    RAG_TIMEOUT_MS: '300'
  });
  t.after(env.cleanup);

  const ingested = await env.rag.ingest(env.user.id, readFixture('sample-resume.txt'));
  assert.equal(ingested.backend, 'js-tfidf');

  const result = await env.rag.search(env.user.id, 'Python API latency', 3);
  assert.equal(result.backend, 'js-tfidf');
  assert.ok(result.chunks.length >= 1);

  const health = await env.rag.health();
  assert.equal(health.ok, false);
  assert.equal(health.js.ok, true);
});
