/**
 * Small, dependency-free text helpers used by the tools, the ATS scanner and
 * the JS fallback RAG index.
 */

/**
 * Standard English function words. Used by resume retrieval, where content
 * words such as "experience", "team" and "skills" must stay searchable.
 */
const FUNCTION_WORDS = `a about above after again against all am an and any are aren't as at be because been before being below between both but by can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't my myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she she'd she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's these they they'd they'll they're they've this those through to too under until up very was wasn't we we'd we'll we're we've were weren't what what's when when's where where's which while who who's whom why why's with won't would wouldn't you you'd you'll you're you've your yours yourself yourselves also`;

/**
 * Function words plus job-description boilerplate. Used for ATS keyword
 * extraction, where generic hiring language is noise rather than signal.
 */
export const STOPWORDS = new Set(
  `${FUNCTION_WORDS} using use used will role work experience team need needs needed required requirements hiring hire strong knowledge years year plus nice must ability able candidate candidates job description responsibilities qualifications preferred`.split(
    /\s+/,
  ),
);

/** Stopwords for retrieval: function words only. */
export const RETRIEVAL_STOPWORDS = new Set(FUNCTION_WORDS.split(/\s+/));

/** Common multi-word skills worth matching as a single ATS keyword. */
export const TECH_PHRASES = [
  'machine learning',
  'deep learning',
  'data structures',
  'system design',
  'rest api',
  'rest apis',
  'ci cd',
  'unit testing',
  'test driven development',
  'object oriented programming',
  'node js',
  'react js',
  'next js',
  'spring boot',
  'power bi',
  'tableau',
  'sql server',
  'google cloud',
  'aws',
  'azure',
  'docker',
  'kubernetes',
  'microservices',
  'distributed systems',
  'natural language processing',
  'computer vision',
  'product management',
  'stakeholder management',
  'a b testing',
  'problem solving',
  'communication skills',
  'cross functional',
  'data visualization',
  'feature engineering',
  'model deployment',
  'prompt engineering',
  'large language models',
];

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

export function escapeRegExp(value) {
  return value.replace(ESCAPE_RE, '\\$&');
}

export function tokenize(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length > 0);
}

export function words(text = '') {
  return String(text).trim().split(/\s+/).filter(Boolean);
}

export function countWords(text = '') {
  return words(text).length;
}

/** Count a single token or a phrase in a case-insensitive, plural-tolerant way. */
export function countTerm(text, term) {
  if (!term) return 0;
  const source = String(text);
  const escaped = escapeRegExp(term.trim().toLowerCase());
  const pattern = term.includes(' ') ? escaped : `${escaped}(?:s|es)?`;
  const re = new RegExp(`(?:^|[^a-z0-9])${pattern}(?:$|[^a-z0-9])`, 'gi');
  return (source.match(re) || []).length;
}

/**
 * Frequency-ranked keywords with curated multi-word phrases boosted so they
 * survive the top-N cut. Returns [{ term, count }].
 */
export function extractKeywords(text, limit = 30) {
  const lower = String(text).toLowerCase();
  const freq = new Map();
  for (const token of tokenize(lower)) {
    if (token.length < 2) continue;
    if (STOPWORDS.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    freq.set(token, (freq.get(token) || 0) + 1);
  }
  for (const phrase of TECH_PHRASES) {
    const count = countTerm(lower, phrase);
    if (count > 0) freq.set(phrase, (freq.get(phrase) || 0) + count + 2);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

export function truncate(text = '', maxChars = 1200) {
  const value = String(text);
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function round1(value) {
  return Math.round(value * 10) / 10;
}

/** Convert arbitrary text into a safe slug-ish token for lookups. */
export function normalizeKey(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
