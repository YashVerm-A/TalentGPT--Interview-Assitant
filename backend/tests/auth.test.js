import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import { createTestEnv } from './helpers.js';

function uniqueEmail() {
  return `auth-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
}

test('register, login, me and logout work end to end', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const request = supertest(env.app);
  const email = uniqueEmail();

  const register = await request
    .post('/api/auth/register')
    .send({ email: email.toUpperCase(), password: 'correct-horse-battery' });
  assert.equal(register.status, 201);
  assert.ok(register.body.token);
  assert.equal(register.body.user.email, email);
  assert.equal(register.body.user.password_hash, undefined);

  const duplicate = await request
    .post('/api/auth/register')
    .send({ email, password: 'correct-horse-battery' });
  assert.equal(duplicate.status, 409);

  const wrong = await request.post('/api/auth/login').send({ email, password: 'wrong-password' });
  assert.equal(wrong.status, 401);

  const login = await request.post('/api/auth/login').send({ email, password: 'correct-horse-battery' });
  assert.equal(login.status, 200);
  const token = login.body.token;

  const me = await request.get('/api/auth/me').set('Authorization', `Bearer ${token}`);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, email);
  assert.equal(me.body.resume, null);

  const logout = await request.post('/api/auth/logout').set('Authorization', `Bearer ${token}`);
  assert.equal(logout.status, 200);

  const afterLogout = await request.get('/api/auth/me').set('Authorization', `Bearer ${token}`);
  assert.equal(afterLogout.status, 401);
});

test('protected routes reject missing or invalid tokens', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const request = supertest(env.app);

  assert.equal((await request.get('/api/auth/me')).status, 401);
  assert.equal((await request.get('/api/resume')).status, 401);
  assert.equal(
    (await request.get('/api/auth/me').set('Authorization', 'Bearer not-a-token')).status,
    401
  );
});

test('registration validates email and password', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  const request = supertest(env.app);

  const badEmail = await request
    .post('/api/auth/register')
    .send({ email: 'not-an-email', password: 'correct-horse-battery' });
  assert.equal(badEmail.status, 400);
  assert.ok(badEmail.body.details.length >= 1);

  const shortPassword = await request
    .post('/api/auth/register')
    .send({ email: uniqueEmail(), password: 'short' });
  assert.equal(shortPassword.status, 400);
  assert.equal(shortPassword.body.code, 'VALIDATION_ERROR');
});
