import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import { TtlCache, hashKey } from '../src/services/cache.js';
import { RequestQueue, QueueFullError, QueueTimeoutError } from '../src/services/requestQueue.js';
import { consumeMessage, getQuota, refundMessage } from '../src/services/quota.js';
import { createByokService, encryptSecret, decryptSecret } from '../src/services/byok.js';
import { prepareToolCall, executeToolRepairing } from '../src/tools/registry.js';
import { createTestEnv, ingestSample } from './helpers.js';

test('TTL cache expires entries, bounds size and hashes keys stably', () => {
  let now = 1_000;
  const cache = new TtlCache({ ttlMs: 100, maxEntries: 2, now: () => now });

  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  now = 1_101;
  assert.equal(cache.get('a'), undefined);

  now = 2_000;
  cache.set('a', 1);
  cache.set('b', 2);
  cache.get('a');
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.stats().size, 2);

  cache.set('prompt:1', 'x');
  cache.set('tool:1', 'y');
  assert.equal(cache.deleteByPrefix('prompt:'), 1);
  assert.equal(cache.get('prompt:1'), undefined);

  assert.equal(hashKey({ b: 2, a: 1 }), hashKey({ a: 1, b: 2 }));
  assert.notEqual(hashKey({ a: 1 }), hashKey({ a: 2 }));
});

test('request queue applies concurrency, positions, bounds and timeouts', async () => {
  const queue = new RequestQueue({ concurrency: 1, maxQueue: 1, timeoutMs: 0 });
  const positions = [];
  const releaseFirst = await queue.acquire();
  assert.deepEqual(queue.stats(), { active: 1, waiting: 0, concurrency: 1, max_queue: 1 });

  const second = queue.acquire({ onPosition: (position) => positions.push(position) });
  assert.deepEqual(
    { active: queue.stats().active, waiting: queue.stats().waiting },
    { active: 1, waiting: 1 }
  );
  assert.ok(positions.includes(1));
  await assert.rejects(queue.acquire(), (error) => error instanceof QueueFullError);

  releaseFirst();
  const releaseSecond = await second;
  assert.equal(queue.stats().active, 1);
  releaseSecond();
  assert.equal(queue.stats().active, 0);
  assert.equal(queue.totalServed, 2);
});

test('request queue rejects a waiter after its timeout and on abort', async () => {
  const queue = new RequestQueue({ concurrency: 1, maxQueue: 2, timeoutMs: 25 });
  const release = await queue.acquire();
  await assert.rejects(queue.acquire(), (error) => error instanceof QueueTimeoutError);
  release();

  const queue2 = new RequestQueue({ concurrency: 1, maxQueue: 2, timeoutMs: 0 });
  const release2 = await queue2.acquire();
  const controller = new AbortController();
  const pending = queue2.acquire({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError');
  assert.equal(queue2.stats().waiting, 0);
  release2();
});

test('daily quota counts down, blocks at the limit and refunds', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const now = new Date('2026-12-05T10:00:00Z');

  assert.deepEqual(getQuota(env.db, env.user.id, 2, now), {
    limit: 2,
    used: 0,
    remaining: 2,
    day: '2026-12-05',
    reset_at: '2026-12-06T00:00:00.000Z'
  });

  const first = consumeMessage(env.db, env.user.id, 2, now);
  assert.equal(first.allowed, true);
  assert.equal(first.quota.remaining, 1);
  const second = consumeMessage(env.db, env.user.id, 2, now);
  assert.equal(second.allowed, true);
  assert.equal(second.quota.remaining, 0);
  const third = consumeMessage(env.db, env.user.id, 2, now);
  assert.equal(third.allowed, false);

  refundMessage(env.db, env.user.id, now);
  assert.equal(getQuota(env.db, env.user.id, 2, now).used, 1);

  const tomorrow = new Date('2026-12-06T00:00:01Z');
  assert.equal(getQuota(env.db, env.user.id, 2, tomorrow).used, 0);
});

test('BYOK encrypts at rest, binds ciphertext to user/provider and never lists keys', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const byok = createByokService({ db: env.db, config: env.config });
  assert.equal(byok.enabled, true);

  const secret = 'sk-live-super-secret-value';
  byok.saveKey(env.user.id, 'groq', secret);

  const row = env.db
    .prepare('SELECT * FROM user_provider_keys WHERE user_id = ? AND provider = ?')
    .get(env.user.id, 'groq');
  assert.ok(row);
  assert.notEqual(row.encrypted_key, secret);
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.equal(byok.getKey(env.user.id, 'groq'), secret);

  const listed = byok.listKeys(env.user.id);
  assert.equal(listed.length, 1);
  assert.deepEqual(Object.keys(listed[0]).sort(), ['configured', 'created_at', 'provider', 'updated_at']);
  assert.ok(!JSON.stringify(listed).includes(secret));

  // Moving ciphertext to another provider must fail authentication.
  env.db
    .prepare('UPDATE user_provider_keys SET provider = ? WHERE user_id = ? AND provider = ?')
    .run('gemini', env.user.id, 'groq');
  assert.equal(byok.getKey(env.user.id, 'gemini'), null);

  byok.saveKey(env.user.id, 'groq', secret);
  assert.equal(byok.deleteKey(env.user.id, 'groq'), true);
  assert.equal(byok.getKey(env.user.id, 'groq'), null);
});

test('AES-GCM rejects tampered ciphertext and the wrong key', () => {
  const payload = encryptSecret({ value: 'hello', aad: 'user:provider' }, 'a'.repeat(32));
  assert.equal(decryptSecret({ ...payload, aad: 'user:provider' }, 'a'.repeat(32)), 'hello');
  assert.throws(() => decryptSecret({ ...payload, aad: 'other:provider' }, 'a'.repeat(32)));
  assert.throws(() => decryptSecret({ ...payload, aad: 'user:provider' }, 'b'.repeat(32)));
  const tampered = {
    ...payload,
    encrypted: Buffer.from('tampered').toString('base64'),
    aad: 'user:provider'
  };
  assert.throws(() => decryptSecret(tampered, 'a'.repeat(32)));
});

test('BYOK is disabled without ENCRYPTION_KEY', async (t) => {
  const env = createTestEnv({ ENCRYPTION_KEY: '' });
  t.after(env.cleanup);
  const byok = createByokService({ db: env.db, config: env.config });
  assert.equal(byok.enabled, false);
  assert.deepEqual(byok.keysForProviders(env.user.id, ['groq']), {});
  assert.throws(
    () => byok.saveKey(env.user.id, 'groq', 'key'),
    (error) => error.status === 503 && error.code === 'BYOK_DISABLED'
  );
});

test('tool validation repairs safe aliases and returns graceful errors', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const repaired = prepareToolCall('rag_retrieval', { q: 'Python', topK: '2' });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.repaired, true);
  assert.deepEqual(repaired.input, { query: 'Python', top_k: 2 });

  const executed = await executeToolRepairing('rag_retrieval', { q: 'Python' }, env.ctx);
  assert.equal(executed.ok, true);
  assert.ok(executed.result.chunks.length >= 1);

  const invalid = await executeToolRepairing('rag_retrieval', { query: '' }, env.ctx);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_TOOL_ARGUMENTS');
  assert.match(invalid.error, /Invalid arguments for rag_retrieval/);

  const unknown = await executeToolRepairing('does_not_exist', {}, env.ctx);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'TOOL_UNAVAILABLE');
  assert.match(unknown.error, /Tool unavailable/);
});

test('rate limiter returns 429 with a friendly message', async (t) => {
  const env = createTestEnv({
    RATE_LIMIT_ENABLED: 'true',
    RATE_LIMIT_MAX: '2',
    RATE_LIMIT_WINDOW_MS: '60000'
  });
  t.after(env.cleanup);
  const request = supertest(env.app);

  assert.equal((await request.get('/api/health')).status, 200);
  assert.equal((await request.get('/api/health')).status, 200);
  const limited = await request.get('/api/health');
  assert.equal(limited.status, 429);
  assert.match(limited.body.error, /Too many requests/);
});

test('chat enforces the daily quota and replays a completed request id', async (t) => {
  const env = createTestEnv({ DAILY_USER_MESSAGE_LIMIT: '1' });
  t.after(env.cleanup);

  const register = await supertest(env.app)
    .post('/api/auth/register')
    .send({ email: `quota-${Date.now()}@example.com`, password: 'password-123' });
  assert.equal(register.status, 201);
  const token = register.body.token;
  const requestId = `req-${Date.now()}`;

  async function chatOnce(id) {
    return supertest(env.app)
      .post('/api/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'Hello coach, what should I prepare first?', request_id: id });
  }

  const first = await chatOnce(requestId);
  assert.equal(first.status, 200);
  assert.match(first.headers['content-type'], /text\/event-stream/);
  assert.match(first.text, /event: final/);
  assert.match(first.text, /event: tool_call_start/);

  const replay = await chatOnce(requestId);
  assert.equal(replay.status, 200);
  assert.match(replay.text, /"replayed":true/);

  const other = await chatOnce(`req-${Date.now()}-other`);
  assert.equal(other.status, 429);
  assert.equal(other.body.code, 'DAILY_QUOTA_EXCEEDED');

  const messages = env.db
    .prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE user_id = (SELECT id FROM users WHERE email = ?)')
    .get(register.body.user.email);
  assert.equal(messages.count, 2);
});

test('chat requires consent when REQUIRE_CONSENT is enabled', async (t) => {
  const env = createTestEnv({ REQUIRE_CONSENT: 'true' });
  t.after(env.cleanup);
  const request = supertest(env.app);

  const register = await request
    .post('/api/auth/register')
    .send({ email: `consent-${Date.now()}@example.com`, password: 'password-123' });
  assert.equal(register.status, 400);
  assert.equal(register.body.code, 'CONSENT_REQUIRED');

  const withConsent = await request.post('/api/auth/register').send({
    email: `consent-${Date.now()}@example.com`,
    password: 'password-123',
    accept_privacy: true
  });
  assert.equal(withConsent.status, 201);
  assert.ok(withConsent.body.user.consent_at);

  const chat = await request
    .post('/api/chat')
    .set('Authorization', `Bearer ${withConsent.body.token}`)
    .send({ message: 'Hello' });
  assert.equal(chat.status, 200);
});

test('status and settings expose provider metadata without keys', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const request = supertest(env.app);

  const register = await request
    .post('/api/auth/register')
    .send({ email: `status-${Date.now()}@example.com`, password: 'password-123' });
  const token = register.body.token;

  const status = await request.get('/api/status').set('Authorization', `Bearer ${token}`);
  assert.equal(status.status, 200);
  assert.equal(status.body.llm.order[0], 'demo');
  assert.equal(status.body.quota.limit, 30);
  assert.ok(status.body.queue.concurrency >= 1);
  assert.equal(status.body.byok.enabled, true);

  const settings = await request.get('/api/settings').set('Authorization', `Bearer ${token}`);
  assert.equal(settings.status, 200);
  assert.ok(settings.body.byok.providers.length >= 1);
  assert.ok(settings.body.byok.providers.every((provider) => !('api_key' in provider)));

  const saved = await request
    .post('/api/settings/keys')
    .set('Authorization', `Bearer ${token}`)
    .send({ provider: 'groq', api_key: 'sk-user-owned-test-key' });
  assert.equal(saved.status, 200);
  assert.ok(!JSON.stringify(saved.body).includes('sk-user-owned-test-key'));
  const configured = saved.body.providers.find((provider) => provider.name === 'groq');
  assert.equal(configured.configured, true);

  const removed = await request
    .delete('/api/settings/keys/groq')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deleted, true);
});
