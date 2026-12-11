#!/usr/bin/env node
/**
 * End-to-end smoke test against a running Docker stack.
 *
 *   node scripts/docker-smoke.mjs
 *   SMOKE_BASE_URL=https://coach.example.com node scripts/docker-smoke.mjs
 *
 * Registers a throwaway account, uploads a resume, asks a question and checks
 * that the SSE stream contains a live tool trace and a final answer. Uses the
 * demo provider when no live key is configured, so it is safe in CI.
 */
const BASE = (process.env.SMOKE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 120_000);

const SAMPLE_RESUME = `
Jordan Lee
Senior Backend Engineer
jordan.lee@example.com | Berlin

SUMMARY
Backend engineer with 7 years building Python and Node.js services, event-driven
systems and internal developer platforms. Comfortable owning reliability.

EXPERIENCE
Staff Engineer, Northwind Labs (2022-present)
- Led migration of the billing service to Python/FastAPI, cutting p95 latency 38%.
- Built Kafka consumers processing 40M events/day with at-least-once delivery.
- Mentored 4 engineers and introduced incident review practice.

Backend Engineer, Acme Cloud (2019-2022)
- Designed a Node.js API gateway serving 12k requests/second.
- Reduced Postgres query time 60% with indexes and query rewrites.

SKILLS
Python, FastAPI, Node.js, TypeScript, PostgreSQL, Redis, Kafka, Docker, AWS, Kubernetes

EDUCATION
BSc Computer Science, Technical University of Berlin, 2018
`.trim();

function fail(message, details) {
  console.error(`SMOKE FAIL: ${message}`);
  if (details) console.error(details);
  process.exit(1);
}

async function waitForHealth() {
  const deadline = Date.now() + 90_000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) {
        const body = await response.json();
        console.log(
          `health ok · provider=${body.provider} · model=${body.model} · rag=${body.rag?.backend || body.rag?.mode || 'unknown'}`
        );
        return body;
      }
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  fail(`health check did not become ready: ${lastError}`);
}

async function register() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `smoke-${suffix}@talentgpt.local`;
  const password = `smoke-${Math.random().toString(36).slice(2)}-${suffix}`;
  const response = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, accept_privacy: true })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(`register failed (${response.status})`, body);
  console.log(`registered ${email}`);
  return { token: body.token, email };
}

async function uploadResume(token) {
  const form = new FormData();
  form.set(
    'resume',
    new Blob([SAMPLE_RESUME], { type: 'text/plain' }),
    'jordan-lee-resume.txt'
  );
  const response = await fetch(`${BASE}/api/resume/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(`resume upload failed (${response.status})`, body);
  console.log(`resume indexed · ${body.resume.chunk_count} chunks · ${body.resume.backend}`);
}

async function chat(token) {
  const requestId = `smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({
        message:
          'Using my resume, summarize my strongest backend experience and which company should I research next?',
        request_id: requestId
      }),
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timer);
    fail(`chat request failed: ${error.message}`);
  }

  if (!response.ok) {
    const body = await response.text();
    clearTimeout(timer);
    fail(`chat returned ${response.status}`, body);
  }

  const events = [];
  let buffer = '';
  let text = '';
  let finalText = '';
  let providerEvents = 0;

  try {
    for await (const chunk of response.body) {
      buffer += Buffer.from(chunk).toString('utf8');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const eventLine = frame.split('\n').find((line) => line.startsWith('event: '));
        const dataLines = frame
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6));
        if (!eventLine || !dataLines.length) continue;

        const event = eventLine.slice(7).trim();
        let data = {};
        try {
          data = JSON.parse(dataLines.join('\n'));
        } catch {
          continue;
        }
        events.push(event);
        if (event === 'assistant_delta') text += data.text || '';
        if (event === 'assistant_reset') text = '';
        if (event === 'final') finalText = data.text || text;
        if (event === 'provider_switched') providerEvents += 1;
        if (event === 'error') console.log(`stream error · ${data.code || 'ERROR'} · ${data.message}`);
        if (event === 'done') {
          clearTimeout(timer);
          break;
        }
      }
      if (events.includes('done')) break;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }

  const toolStarts = events.filter((event) => event === 'tool_call_start').length;
  const toolResults = events.filter((event) => event === 'tool_call_result').length;

  if (!events.includes('open')) fail('missing SSE open event');
  if (!events.includes('final')) fail('missing SSE final event');
  if (!events.includes('done')) fail('missing SSE done event');
  if (!finalText.trim()) fail('final answer was empty');
  if (toolStarts < 1) fail('no tool calls were streamed');
  if (toolResults < toolStarts) fail('tool calls were not paired with results');

  console.log(
    `chat ok · ${toolStarts} tool call(s) · ${providerEvents} provider switch(es) · ${finalText.length} answer chars`
  );
  console.log(`answer preview: ${finalText.replace(/\s+/g, ' ').slice(0, 160)}…`);
}

async function main() {
  console.log(`Docker smoke test against ${BASE}`);
  await waitForHealth();
  const { token } = await register();
  await uploadResume(token);
  await chat(token);
  console.log('SMOKE PASS');
}

main().catch((error) => fail(error.message, error.stack));
