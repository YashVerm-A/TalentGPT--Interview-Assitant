import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db/index.js';
import { createLogger } from '../src/utils/logger.js';
import { createRagService } from '../src/rag/index.js';
import { createApp } from '../src/app.js';
import { createLlmRouter } from '../src/llm/index.js';

/**
 * Build an isolated app: in-memory SQLite, temp data dir, JS RAG, demo mode,
 * fast bcrypt and rate limiting disabled.
 */
export function createTestEnv(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'talentgpt-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-that-is-long-enough-for-hs256',
    DATA_DIR: dataDir,
    RAG_MODE: 'js',
    DEMO_MODE: 'true',
    LOG_LEVEL: 'error',
    BCRYPT_ROUNDS: '4',
    RAG_TIMEOUT_MS: '500',
    RATE_LIMIT_ENABLED: 'false',
    REQUIRE_CONSENT: 'false',
    ENCRYPTION_KEY: 'test-encryption-key-that-is-long-enough-32',
    LLM_PROVIDERS: 'demo',
    ...overrides
  });
  const db = createDb(':memory:');
  const logger = createLogger({ level: 'error' });
  const rag = createRagService({ config, logger });
  const llm =
    overrides.llm ||
    createLlmRouter({ providerSettings: config.providerSettings, logger, demoDelayMs: 0 });
  const user = {
    id: randomUUID(),
    email: `user-${randomUUID()}@example.com`,
    created_at: new Date().toISOString()
  };
  db.prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)').run(
    user.id,
    user.email,
    'not-a-real-hash'
  );
  const ctx = {
    userId: user.id,
    db,
    rag,
    config,
    getResume: () => db.prepare('SELECT * FROM resumes WHERE user_id = ?').get(user.id)
  };
  const app = createApp({ config, db, logger, rag, llm: llm });

  return {
    config,
    db,
    logger,
    rag,
    user,
    ctx,
    app,
    dataDir,
    cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true })
  };
}

export function readFixture(name) {
  return fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

export async function ingestSample(env, { text = readFixture('sample-resume.txt'), filename = 'sample-resume.txt' } = {}) {
  const result = await env.rag.ingest(env.user.id, text);
  env.db
    .prepare(
      `INSERT INTO resumes (user_id, filename, mime_type, text, chunk_count)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET text = excluded.text, chunk_count = excluded.chunk_count`
    )
    .run(env.user.id, filename, 'text/plain', text, result.chunks);
  return result;
}
