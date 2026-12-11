/**
 * Conversation context builder.
 *
 * Loads a bounded window of chat history and produces a short deterministic
 * rolling summary for older turns. This caps prompt size without an extra LLM
 * call, which keeps the free tier usable and avoids sending more personal data
 * than necessary.
 */
import { truncate } from '../utils/text.js';

const MAX_LOOKBACK = 120;

function contentOf(row) {
  return String(row.content || '').replace(/\s+/g, ' ').trim();
}

export function buildChatContext(db, userId, config, { excludeId = null } = {}) {
  const rows = db
    .prepare(
      `SELECT id, role, content FROM chat_messages
       WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`
    )
    .all(userId, MAX_LOOKBACK)
    .reverse();

  const eligible = rows.filter(
    (row) => row.id !== excludeId && ['user', 'assistant'].includes(row.role) && contentOf(row)
  );

  const recent = [];
  let chars = 0;
  for (let index = eligible.length - 1; index >= 0; index -= 1) {
    const row = eligible[index];
    const text = contentOf(row);
    const cost = text.length + 16;
    if (recent.length >= config.maxHistoryMessages) break;
    if (chars + cost > config.maxHistoryChars && recent.length > 0) break;
    recent.unshift({ role: row.role, content: truncate(text, Math.max(500, config.maxHistoryChars / 4)) });
    chars += cost;
  }

  const cutoff = eligible.length - recent.length;
  const older = eligible.slice(0, Math.max(0, cutoff));
  let summary = '';
  if (older.length) {
    const pieces = older.map((row) => {
      const who = row.role === 'user' ? 'User' : 'Assistant';
      return `${who}: ${truncate(contentOf(row), 180)}`;
    });
    summary = truncate(
      `Earlier conversation summary (not verbatim): ${pieces.join(' | ')}`,
      config.summaryMaxChars
    );
  }

  return { history: recent, summary, truncated: cutoff > 0 };
}
