/**
 * Provider registry configuration.
 *
 * Defaults, model names, free-tier notes and provider limits live in
 * `config/providers.json`. Environment variables override keys, models and
 * base URLs, so no model name or key is hardcoded in application code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, '../../..');

function asInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function applyEnvToProvider(name, provider, env) {
  const next = { ...provider };
  if (provider.apiKeyEnv) next.apiKey = env[provider.apiKeyEnv] || '';
  if (provider.baseUrlEnv && env[provider.baseUrlEnv]) next.baseUrl = env[provider.baseUrlEnv];
  if (provider.modelEnv && env[provider.modelEnv]) next.model = env[provider.modelEnv];
  next.model = next.model || next.defaultModel || '';
  next.requiresApiKey = provider.requiresApiKey !== false && Boolean(provider.apiKeyEnv);
  next.configured = next.requiresApiKey ? Boolean(next.apiKey) : true;
  return next;
}

function parseOrder(raw, fallback, providers) {
  const list = String(raw || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const chosen = list.length ? list : fallback;
  const unknown = chosen.filter((name) => !providers[name]);
  if (unknown.length) {
    throw new Error(`Unknown LLM provider(s) in LLM_PROVIDERS: ${unknown.join(', ')}`);
  }
  return [...new Set(chosen)];
}

export function loadProviderSettings(env = process.env, { file } = {}) {
  const configPath =
    file || env.PROVIDERS_CONFIG_PATH || path.join(PROJECT_ROOT, 'config', 'providers.json');
  const raw = readJson(configPath);
  const providers = {};
  for (const [name, provider] of Object.entries(raw.providers || {})) {
    providers[name] = applyEnvToProvider(name, provider, env);
  }

  const order = parseOrder(env.LLM_PROVIDERS, raw.defaultOrder || ['demo'], providers);
  const retry = {
    attemptsPerProvider: asInt(env.LLM_RETRY_ATTEMPTS, raw.retry?.attemptsPerProvider ?? 2),
    backoffMs: asInt(env.LLM_RETRY_BACKOFF_MS, raw.retry?.backoffMs ?? 600),
    maxBackoffMs: asInt(env.LLM_RETRY_MAX_BACKOFF_MS, raw.retry?.maxBackoffMs ?? 5000)
  };
  const circuitBreaker = {
    failureThreshold: asInt(
      env.LLM_CIRCUIT_FAILURES,
      raw.circuitBreaker?.failureThreshold ?? 3
    ),
    cooldownMs: asInt(env.LLM_CIRCUIT_COOLDOWN_MS, raw.circuitBreaker?.cooldownMs ?? 60000)
  };

  return {
    configPath,
    order,
    providers,
    requestTimeoutMs: asInt(env.LLM_REQUEST_TIMEOUT_MS, raw.requestTimeoutMs ?? 30000),
    retry,
    circuitBreaker
  };
}
