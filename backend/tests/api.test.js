import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import { createTestEnv, readFixture } from './helpers.js';

function uniqueEmail() {
  return `api-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
}

async function register(app) {
  const response = await supertest(app)
    .post('/api/auth/register')
    .send({ email: uniqueEmail(), password: 'correct-horse-battery' });
  assert.equal(response.status, 201);
  return { token: response.body.token, userId: response.body.user.id };
}

function sseParser(res, callback) {
  let text = '';
  res.setEncoding('utf8');
  res.on('data', (chunk) => {
    text += chunk;
  });
  res.on('end', () => callback(null, text));
}

async function chat(app, token, message) {
  const response = await supertest(app)
    .post('/api/chat')
    .set('Authorization', `Bearer ${token}`)
    .send({ message })
    .buffer(true)
    .parse(sseParser)
    .timeout({ response: 20_000 });
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /text\/event-stream/);
  return response.body;
}

test('health endpoint reports demo mode and RAG status', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const response = await supertest(env.app).get('/api/health');
  assert.equal(response.status, 200);
  assert.equal(response.body.status, 'ok');
  assert.equal(response.body.demo_mode, true);
  assert.equal(response.body.rag.mode, 'js');
  assert.equal(response.body.rag.js.ok, true);
});

test('resume upload, metadata, download-free preview and delete', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const { token } = await register(env.app);

  const upload = await supertest(env.app)
    .post('/api/resume/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('resume', Buffer.from(readFixture('sample-resume.txt')), {
      filename: 'sample-resume.txt',
      contentType: 'text/plain'
    });
  assert.equal(upload.status, 200);
  assert.ok(upload.body.resume.chunk_count >= 1);
  assert.equal(upload.body.resume.backend, 'js-tfidf');

  const metadata = await supertest(env.app)
    .get('/api/resume')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(metadata.status, 200);
  assert.equal(metadata.body.resume.filename, 'sample-resume.txt');
  assert.ok(metadata.body.resume.preview.length > 20);

  const deleted = await supertest(env.app)
    .delete('/api/resume')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted, true);

  const after = await supertest(env.app)
    .get('/api/resume')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(after.body.resume, null);
});

test('resume upload rejects unsupported and too-short files', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const { token } = await register(env.app);

  const unsupported = await supertest(env.app)
    .post('/api/resume/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('resume', Buffer.from('MZ'), {
      filename: 'bad.exe',
      contentType: 'application/x-msdownload'
    });
  assert.equal(unsupported.status, 415);

  const tooShort = await supertest(env.app)
    .post('/api/resume/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('resume', Buffer.from('hello'), {
      filename: 'short.txt',
      contentType: 'text/plain'
    });
  assert.equal(tooShort.status, 422);
});

test('chat streams tool trace events and persists history', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const { token } = await register(env.app);

  const stream = await chat(env.app, token, 'Research Google for me and tell me their interview style');
  assert.match(stream, /event: tool_call_start/);
  assert.match(stream, /"name":"company_research"/);
  assert.match(stream, /event: tool_call_result/);
  assert.match(stream, /event: assistant_delta/);
  assert.match(stream, /event: final/);
  assert.match(stream, /event: done/);

  const history = await supertest(env.app)
    .get('/api/history')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(history.status, 200);
  assert.equal(history.body.messages.length, 2);
  assert.equal(history.body.messages[0].role, 'user');
  assert.equal(history.body.messages[1].role, 'assistant');

  const cleared = await supertest(env.app)
    .delete('/api/history')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.deleted, 2);
});

test('weakness summary aggregates findings from chat', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const { token } = await register(env.app);

  await chat(env.app, token, 'Give me feedback on my answer');
  const summary = await supertest(env.app)
    .get('/api/weakness/summary')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.attempts, 1);
  assert.ok(summary.body.latest.score >= 0);
  assert.ok(Array.isArray(summary.body.recurring_issues));
});

test('study plan can be fetched and checklist state persisted', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const { token } = await register(env.app);

  await chat(env.app, token, 'Make me a 5 day study plan for a backend engineer role at Amazon');
  const latest = await supertest(env.app)
    .get('/api/study-plan/latest')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(latest.status, 200);
  assert.equal(latest.body.plan.days, 5);

  const planId = latest.body.plan.id;
  const patched = await supertest(env.app)
    .patch(`/api/study-plan/${planId}/items/day-1`)
    .set('Authorization', `Bearer ${token}`)
    .send({ done: true });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.plan.items.find((item) => item.id === 'day-1').done, true);

  const fetched = await supertest(env.app)
    .get(`/api/study-plan/${planId}`)
    .set('Authorization', `Bearer ${token}`);
  assert.equal(fetched.body.plan.items.find((item) => item.id === 'day-1').done, true);

  const badItem = await supertest(env.app)
    .patch(`/api/study-plan/${planId}/items/not-real`)
    .set('Authorization', `Bearer ${token}`)
    .send({ done: true });
  assert.equal(badItem.status, 404);
});

test('chat validates input and requires authentication', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  assert.equal((await supertest(env.app).post('/api/chat').send({ message: 'hi' })).status, 401);

  const { token } = await register(env.app);
  const empty = await supertest(env.app)
    .post('/api/chat')
    .set('Authorization', `Bearer ${token}`)
    .send({ message: '   ' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, 'VALIDATION_ERROR');
});
