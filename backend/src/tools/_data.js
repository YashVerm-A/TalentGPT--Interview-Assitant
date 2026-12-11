import { readFileSync } from 'node:fs';

/** Load a JSON knowledge base relative to this directory. */
export function loadJson(relativePath) {
  const url = new URL(relativePath, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}
