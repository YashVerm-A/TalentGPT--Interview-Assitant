/**
 * In-memory TTL cache for deterministic tool results and repeated prompts.
 *
 * Nothing is written to disk and every key is scoped to a user id. The cache
 * is intentionally small and bounded so a public instance cannot grow without
 * limit.
 */
import { createHash } from 'node:crypto';

function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
    .join(',')}}`;
}

export function hashKey(...parts) {
  return createHash('sha256').update(parts.map(stable).join('|')).digest('hex');
}

export class TtlCache {
  constructor({ ttlMs = 300_000, maxEntries = 500, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Refresh recency so the bounded map evicts the least-recently used key.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    return value;
  }

  delete(key) {
    return this.entries.delete(key);
  }

  deleteByPrefix(prefix) {
    let removed = 0;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear() {
    this.entries.clear();
  }

  stats() {
    return {
      size: this.entries.size,
      max: this.maxEntries,
      hits: this.hits,
      misses: this.misses
    };
  }
}

export function createToolCache(config) {
  return new TtlCache({
    ttlMs: config.cacheTtlMs,
    maxEntries: config.cacheMaxEntries
  });
}

export function createPromptCache(config) {
  return new TtlCache({
    ttlMs: config.promptCacheTtlMs,
    maxEntries: Math.max(50, Math.floor(config.cacheMaxEntries / 2))
  });
}
