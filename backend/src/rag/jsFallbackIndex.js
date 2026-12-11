/**
 * Pure-JS TF-IDF + cosine-similarity index.
 *
 * This is the always-available fallback when the Python FAISS service is down.
 * The math mirrors the Python service:
 *   - chunks of ~256 whitespace tokens with 40-token overlap
 *   - TF-IDF vectors with smoothed IDF
 *   - L2-normalized vectors, so dot product == cosine similarity
 *   - top-k inner-product search (the same idea as FAISS IndexFlatIP)
 */
import fs from 'node:fs';
import path from 'node:path';
import { RETRIEVAL_STOPWORDS, tokenize } from '../utils/text.js';

export function chunkText(text, { chunkSize = 256, overlap = 40 } = {}) {
  if (chunkSize <= 0 || overlap < 0 || overlap >= chunkSize) {
    throw new Error('chunkSize must be positive and overlap must be smaller than chunkSize');
  }
  const tokens = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [];
  if (tokens.length <= chunkSize) return [tokens.join(' ')];

  const chunks = [];
  const step = chunkSize - overlap;
  for (let start = 0; start < tokens.length; start += step) {
    const end = Math.min(start + chunkSize, tokens.length);
    chunks.push(tokens.slice(start, end).join(' '));
    if (end === tokens.length) break;
  }
  return chunks;
}

function stemTerm(term) {
  if (term === 'apis') return 'api';
  if (/(?:ss|us|is)$/.test(term)) return term;
  if (term.length > 4 && term.endsWith('ies')) return `${term.slice(0, -3)}y`;
  if (term.length > 4 && term.endsWith('sses')) return term.slice(0, -2);
  if (term.length > 3 && term.endsWith('s')) return term.slice(0, -1);
  return term;
}

function indexTerms(text) {
  return tokenize(text)
    .filter((term) => term.length > 1 && !RETRIEVAL_STOPWORDS.has(term))
    .map(stemTerm);
}

function normalizeVector(vector) {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) return vector;
  for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  return vector;
}

/** Build an in-memory TF-IDF index from an array of text chunks. */
export function buildTfidfIndex(chunks) {
  const docs = chunks.map(indexTerms);
  const vocabulary = new Map();
  for (const terms of docs) {
    for (const term of terms) {
      if (!vocabulary.has(term)) vocabulary.set(term, vocabulary.size);
    }
  }
  const vocab = [...vocabulary.keys()];
  const documentFrequency = new Array(vocab.length).fill(0);
  for (const terms of docs) {
    for (const term of new Set(terms)) {
      const id = vocabulary.get(term);
      if (id !== undefined) documentFrequency[id] += 1;
    }
  }
  const totalDocs = Math.max(docs.length, 1);
  const idf = documentFrequency.map((df) => Math.log((totalDocs + 1) / (df + 1)) + 1);

  const vectors = docs.map((terms) => {
    const vector = new Array(vocab.length).fill(0);
    if (terms.length === 0) return vector;
    const frequencies = new Map();
    for (const term of terms) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    for (const [term, count] of frequencies) {
      const id = vocabulary.get(term);
      if (id !== undefined) vector[id] = (count / terms.length) * idf[id];
    }
    return normalizeVector(vector);
  });

  return { chunks: [...chunks], vocab, idf, vectors, dimensions: vocab.length };
}

/** Query a TF-IDF index. Returns [{ index, text, score }] sorted by cosine. */
export function searchTfidf(index, query, topK = 4) {
  if (!index || !index.vocab?.length || !index.vectors?.length) return [];
  const terms = indexTerms(query);
  if (terms.length === 0) return [];

  const termIds = new Map(index.vocab.map((term, i) => [term, i]));
  const queryVector = new Array(index.vocab.length).fill(0);
  const frequencies = new Map();
  for (const term of terms) {
    if (termIds.has(term)) frequencies.set(term, (frequencies.get(term) || 0) + 1);
  }
  if (frequencies.size === 0) return [];

  for (const [term, count] of frequencies) {
    const id = termIds.get(term);
    queryVector[id] = (count / terms.length) * index.idf[id];
  }
  normalizeVector(queryVector);

  const results = [];
  for (let i = 0; i < index.vectors.length; i += 1) {
    const vector = index.vectors[i];
    let score = 0;
    for (let j = 0; j < queryVector.length; j += 1) score += vector[j] * queryVector[j];
    if (score > 0) results.push({ index: i, text: index.chunks[i], score });
  }
  return results.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, topK);
}

function safeId(userId) {
  return String(userId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'unknown';
}

/**
 * Per-user persisted JS indexes. Files live in
 * `<dataDir>/<user_id>/index.json` and are loaded lazily.
 */
export class JsFallbackIndex {
  constructor({ baseDir, chunkSize = 256, overlap = 40 } = {}) {
    if (!baseDir) throw new Error('JsFallbackIndex requires a baseDir');
    this.baseDir = baseDir;
    this.chunkSize = chunkSize;
    this.overlap = overlap;
    this.cache = new Map();
  }

  fileFor(userId) {
    return path.join(this.baseDir, safeId(userId), 'index.json');
  }

  load(userId) {
    if (this.cache.has(userId)) return this.cache.get(userId);
    const file = this.fileFor(userId);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed.chunks) || !Array.isArray(parsed.vectors)) return null;
      this.cache.set(userId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  async ingest(userId, text) {
    const chunks = chunkText(text, { chunkSize: this.chunkSize, overlap: this.overlap });
    if (chunks.length === 0) throw new Error('Cannot index empty resume text.');
    const index = buildTfidfIndex(chunks);
    const record = { ...index, version: 1, createdAt: new Date().toISOString() };
    const file = this.fileFor(userId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(record));
    fs.renameSync(temp, file);
    this.cache.set(userId, record);
    return { chunks: chunks.length, dimensions: index.dimensions, backend: 'js-tfidf' };
  }

  async search(userId, query, topK = 4) {
    const index = this.load(userId);
    if (!index) return { chunks: [], backend: 'js-tfidf', count: 0 };
    const results = searchTfidf(index, query, topK);
    return {
      backend: 'js-tfidf',
      count: results.length,
      chunks: results.map((result) => ({
        index: result.index,
        text: result.text,
        score: result.score
      }))
    };
  }

  async delete(userId) {
    this.cache.delete(userId);
    const dir = path.dirname(this.fileFor(userId));
    fs.rmSync(dir, { recursive: true, force: true });
    return { deleted: true, backend: 'js-tfidf' };
  }

  async health() {
    return { ok: true, backend: 'js-tfidf', cachedUsers: this.cache.size };
  }
}
