/**
 * Central configuration.
 *
 * Everything is read from environment variables (see `.env.example`) with
 * safe development defaults. Provider defaults, models and retry limits live
 * in `config/providers.json`; this file only merges environment overrides.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadProviderSettings } from './llm/providerConfig.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, '../..');

// Load the repository-level .env once. Tests override values via loadConfig().
dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });

const DEFAULT_JWT_SECRET = 'dev-only-insecure-secret-change-me';

function asInt(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

function asBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

function resolveFromRoot(value) {
  return path.isAbsolute(value) ? value : path.resolve(PROJECT_ROOT, value);
}

function isStrongSecret(secret) {
  if (!secret || secret === DEFAULT_JWT_SECRET) return false;
  if (/change-me|insecure|secret-not-for-production|example/i.test(secret)) return false;
  return Buffer.byteLength(secret, 'utf8') >= 32;
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const demoMode = asBool(env.DEMO_MODE, false);
  const ragModeRaw = (env.RAG_MODE || 'python').toLowerCase();
  const ragMode = ragModeRaw === 'js' ? 'js' : 'python';

  const jwtSecret = env.JWT_SECRET || DEFAULT_JWT_SECRET;
  if (isProduction && !isStrongSecret(jwtSecret)) {
    throw new Error(
      'JWT_SECRET must be a random value of at least 32 bytes in production. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
    );
  }

  const corsOrigin = env.CORS_ORIGIN || '';
  if (corsOrigin.split(',').some((origin) => origin.trim() === '*')) {
    throw new Error('CORS_ORIGIN must list explicit origins; the wildcard "*" is not allowed.');
  }

  const providerSettings = loadProviderSettings(
    demoMode ? { ...env, LLM_PROVIDERS: 'demo' } : env,
    { file: env.PROVIDERS_CONFIG_PATH }
  );

  const encryptionKey = env.ENCRYPTION_KEY || '';
  const byokEnabled = encryptionKey.length >= 16;
  if (isProduction && asBool(env.BYOK_ENABLED, true) && !byokEnabled) {
    throw new Error(
      'ENCRYPTION_KEY must be set (32+ random characters) before BYOK can be enabled in production. Set BYOK_ENABLED=false to disable personal API keys.'
    );
  }

  const dataDir = resolveFromRoot(env.DATA_DIR || 'data');
  const dbPath = env.DB_PATH ? resolveFromRoot(env.DB_PATH) : path.join(dataDir, 'talentgpt.db');

  return {
    nodeEnv,
    isProduction,
    isTest: nodeEnv === 'test',
    port: asInt(env.PORT, 3000),
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN || '1h',
    demoMode,
    providerSettings,
    byokEnabled,
    encryptionKey,
    ragServiceUrl: (env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''),
    ragMode,
    ragTimeoutMs: asInt(env.RAG_TIMEOUT_MS, 15000),
    corsOrigin,
    maxUploadMb: asInt(env.MAX_UPLOAD_MB, 10),
    bcryptRounds: asInt(env.BCRYPT_ROUNDS, 12),
    dataDir,
    dbPath,
    indexDir: path.join(dataDir, 'indexes'),
    logLevel: env.LOG_LEVEL || 'info',

    rateLimitEnabled: asBool(env.RATE_LIMIT_ENABLED, !isProduction ? true : true),
    rateLimitWindowMs: asInt(env.RATE_LIMIT_WINDOW_MS, 60_000),
    rateLimitMax: asInt(env.RATE_LIMIT_MAX, 120),
    chatRateLimitWindowMs: asInt(env.CHAT_RATE_LIMIT_WINDOW_MS, 60_000),
    chatRateLimitMax: asInt(env.CHAT_RATE_LIMIT_MAX, 10),
    authRateLimitWindowMs: asInt(env.AUTH_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    authRateLimitMax: asInt(env.AUTH_RATE_LIMIT_MAX, 30),

    dailyUserMessageLimit: asInt(env.DAILY_USER_MESSAGE_LIMIT, 30),
    chatConcurrency: asInt(env.CHAT_CONCURRENCY, 2),
    chatQueueSize: asInt(env.CHAT_QUEUE_SIZE, 12),
    chatQueueTimeoutMs: asInt(env.CHAT_QUEUE_TIMEOUT_MS, 45_000),

    cacheTtlMs: asInt(env.CACHE_TTL_MS, 5 * 60 * 1000),
    promptCacheTtlMs: asInt(env.PROMPT_CACHE_TTL_MS, 60 * 1000),
    cacheMaxEntries: asInt(env.CACHE_MAX_ENTRIES, 500),

    maxHistoryMessages: asInt(env.MAX_HISTORY_MESSAGES, 20),
    maxHistoryChars: asInt(env.MAX_HISTORY_CHARS, 12_000),
    summaryMaxChars: asInt(env.SUMMARY_MAX_CHARS, 1_200),

    requireConsent: asBool(env.REQUIRE_CONSENT, true),
    consentVersion: env.CONSENT_VERSION || '2026-12-05',
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    turnstileSecretKey: env.TURNSTILE_SECRET_KEY || '',
    hcaptchaSiteKey: env.HCAPTCHA_SITE_KEY || '',
    hcaptchaSecretKey: env.HCAPTCHA_SECRET_KEY || '',

    agentTimeoutMs: asInt(env.AGENT_TIMEOUT_MS, 120_000),
    agentMaxIterations: asInt(env.AGENT_MAX_ITERATIONS, 5),
    maxToolResultChars: asInt(env.MAX_TOOL_RESULT_CHARS, 12_000),
    frontendDir: path.join(PROJECT_ROOT, 'frontend')
  };
}

export { isStrongSecret, DEFAULT_JWT_SECRET };
