#!/usr/bin/env node
/**
 * End-to-end demo smoke test.
 *
 * Boots a real server in demo mode with the JavaScript RAG backend, then
 * exercises registration, resume upload, the agent SSE stream, tool tracing,
 * ATS scanning, study-plan persistence and the weakness dashboard.
 *
 * Usage: npm run smoke
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = await mkdtemp(path.join(tmpdir(), 'talentgpt-smoke-'));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const port = Number(process.env.SMOKE_PORT) || (await freePort());
const base = `http://127.0.0.1:${port}`;
let token = '';

const server = spawn(process.execPath, ['backend/src/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    DEMO_MODE: 'true',
    RAG_MODE: process.env.SMOKE_RAG_MODE || 'js',
    DATA_DIR: dataDir,
    JWT_SECRET: 'demo-smoke-test-secret-not-for-production',
    BCRYPT_ROUNDS: '4',
    LOG_LEVEL: 'error'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverLogs = '';
server.stdout.on('data', (chunk) => {
  serverLogs += chunk;
});
server.stderr.on('data', (chunk) => {
  serverLogs += chunk;
});

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) {
      throw new Error(`Server exited during startup (code ${server.exitCode}).\n${serverLogs}`);
    }
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return response.json();
    } catch {
      // Not listening yet.
    }
    await sleep(250);
  }
  throw new Error(`Server did not become healthy.\n${serverLogs}`);
}

async function request(pathname, { method = 'GET', body, headers = {} } = {}) {
  const isForm = body instanceof FormData;
  const response = await fetch(`${base}/api${pathname}`, {
    method,
    headers: {
      ...(isForm ? {} : body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: isForm ? body : body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    throw new Error(`${method} /api${pathname} → ${response.status}: ${text}`);
  }
  return data;
}

async function chat(message) {
  const response = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ message })
  });
  if (!response.ok) {
    throw new Error(`POST /api/chat → ${response.status}: ${await response.text()}`);
  }

  const events = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      if (!frame || frame.startsWith(':')) continue;

      let event = 'message';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        events.push({ event, data: JSON.parse(data) });
      } catch {
        // Ignore malformed frames rather than hiding the actual assertion.
      }
    }
  }

  return events;
}

function expectTool(events, name) {
  const start = events.find((entry) => entry.event === 'tool_call_start' && entry.data.name === name);
  assert(start, `Expected a ${name} tool_call_start event.`);
  const result = events.find(
    (entry) => entry.event === 'tool_call_result' && entry.data.id === start.data.id
  );
  assert(result, `Expected a matching tool_call_result for ${name}.`);
  assert(result.data.latency_ms >= 1, `${name} latency_ms should be positive.`);
  return { start, result };
}

async function main() {
  const health = await waitForHealth();
  assert(health.demo_mode === true, 'Expected demo_mode=true from /api/health.');
  assert(health.database === 'ok', 'Expected database status ok.');
  assert(health.rag?.ok === true, 'Expected the configured RAG backend to report healthy.');
  console.log(`✓ health (demo mode, ${health.rag?.mode === 'python' ? 'Python FAISS' : 'JS TF-IDF'} RAG)`);

  const email = `smoke-${Date.now()}@example.test`;
  const registration = await request('/auth/register', {
    method: 'POST',
    body: { email, password: 'smoke-test-password' }
  });
  token = registration.token;
  assert(token, 'Registration should return a JWT.');
  console.log(`✓ registered ${email}`);

  const resumeBuffer = await readFile(path.join(ROOT, 'backend/tests/fixtures/sample-resume.txt'));
  const form = new FormData();
  form.append('resume', new Blob([resumeBuffer], { type: 'text/plain' }), 'sample-resume.txt');
  const upload = await request('/resume/upload', { method: 'POST', body: form });
  assert(upload.resume.chunk_count >= 1, 'Resume should produce at least one chunk.');
  const expectedBackend = process.env.SMOKE_RAG_MODE === 'python' ? 'python-faiss' : 'js-tfidf';
  assert(
    upload.resume.backend === expectedBackend,
    `Expected ${expectedBackend} ingestion, got ${upload.resume.backend}.`
  );
  console.log(`✓ resume indexed into ${upload.resume.chunk_count} chunk(s) (${upload.resume.backend})`);

  const research = await chat('Research Google for me and tell me their interview style');
  const companyCall = expectTool(research, 'company_research');
  assert(companyCall.result.data.is_error === false, 'company_research should succeed.');
  const final = research.find((entry) => entry.event === 'final');
  assert(final, 'Expected a final event.');
  assert(/google/i.test(final.data.text), 'Final answer should mention Google.');
  assert(research.at(-1)?.event === 'done', 'The stream must end with done.');
  console.log(
    `✓ company research: ${final.data.tool_calls} tool call(s), ${final.data.iterations} iteration(s)`
  );

  const ats = await chat(
    'Run an ATS scan on my resume against this job description: ' +
      'We are hiring a backend engineer with Node.js, Express, PostgreSQL, AWS, Docker, ' +
      'Kubernetes and REST API experience. You will build scalable services, own reliability, ' +
      'and collaborate with product teams. Strong communication and system design skills required.'
  );
  expectTool(ats, 'ats_scan');
  const atsFinal = ats.find((entry) => entry.event === 'final');
  assert(/ATS scan/i.test(atsFinal?.data.text || ''), 'ATS answer should include the scan heading.');
  console.log('✓ ATS scan tool call and final answer');

  await chat('Make me a 7 day study plan for a backend engineer');
  const planResponse = await request('/study-plan/latest');
  assert(planResponse.plan, 'A study plan should be persisted.');
  assert(planResponse.plan.items.length === 7, 'Expected a seven-day plan.');
  const patch = await request(
    `/study-plan/${planResponse.plan.id}/items/${encodeURIComponent('day-1')}`,
    { method: 'PATCH', body: { done: true } }
  );
  assert(
    patch.plan.items.find((item) => item.id === 'day-1')?.done === true,
    'Day 1 should be marked done.'
  );
  const reloaded = await request('/study-plan/latest');
  assert(
    reloaded.plan.items.find((item) => item.id === 'day-1')?.done === true,
    'Plan progress should survive a reload.'
  );
  console.log('✓ study plan persisted and checklist updated');

  await chat(
    'Give me feedback on my answer: We worked on a project and did a lot of things. It was kind of hard but we made changes and it got better.'
  );
  const weakness = await request('/weakness/summary');
  assert(weakness.attempts >= 1, 'Weakness findings should be recorded.');
  assert(typeof weakness.average_score === 'number', 'Weakness summary should include scores.');
  console.log(`✓ weakness dashboard: ${weakness.attempts} attempt(s), score ${weakness.latest.score}`);

  const history = await request('/history');
  assert(history.messages.length >= 6, 'Chat history should contain the conversation.');
  console.log(`✓ history: ${history.messages.length} messages`);

  console.log('\nDemo smoke test passed.');
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`\nDemo smoke test failed: ${error.message}`);
  if (serverLogs.trim()) {
    console.error('\nServer output:\n' + serverLogs.trim());
  }
  process.exitCode = 1;
} finally {
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await Promise.race([once(server, 'exit'), sleep(5000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  await rm(dataDir, { recursive: true, force: true });
  if (!failed) process.exitCode = 0;
}
