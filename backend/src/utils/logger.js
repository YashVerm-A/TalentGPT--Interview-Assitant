/**
 * Minimal structured logger.
 *
 * - One JSON object per line, easy to ingest in any log platform.
 * - Request IDs are attached by the requestId middleware.
 * - Never pass request bodies, resume text, emails or tokens to the logger.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const REDACT_KEYS = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'authorization',
  'apiKey',
  'api_key',
  'ANTHROPIC_API_KEY',
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'OLLAMA_API_KEY',
  'ENCRYPTION_KEY',
  'jwt',
  'secret',
  'resumeText',
  'answer_text',
]);

function redact(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] = REDACT_KEYS.has(key) ? '[redacted]' : redact(val, depth + 1);
  }
  return out;
}

export function createLogger({ level = 'info', name = 'talentgpt' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function write(lvl, message, meta) {
    if ((LEVELS[lvl] ?? 99) < threshold) return;
    const line = {
      time: new Date().toISOString(),
      level: lvl,
      service: name,
      message,
      ...(meta ? redact(meta) : {}),
    };
    const target = lvl === 'error' ? console.error : lvl === 'warn' ? console.warn : console.log;
    target(JSON.stringify(line));
  }

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
    child(bindings) {
      return createLogger({ level, name: `${name}:${bindings?.scope || 'child'}` });
    },
  };
}
