/**
 * Per-user daily message quota.
 *
 * The counter is stored in SQLite so restarts do not reset a user's allowance.
 * Days are UTC dates; the limit comes from DAILY_USER_MESSAGE_LIMIT (30/day by
 * default for the public free deployment).
 */
export function utcDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function resetAt(now = new Date()) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.toISOString();
}

export function getQuota(db, userId, limit, now = new Date()) {
  const day = utcDay(now);
  const row = db
    .prepare('SELECT messages FROM usage_daily WHERE user_id = ? AND day = ?')
    .get(userId, day);
  const used = Math.max(0, Number(row?.messages) || 0);
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    day,
    reset_at: resetAt(now)
  };
}

export function consumeMessage(db, userId, limit, now = new Date()) {
  const day = utcDay(now);
  const transaction = db.transaction(() => {
    const row = db
      .prepare('SELECT messages FROM usage_daily WHERE user_id = ? AND day = ?')
      .get(userId, day);
    const used = Math.max(0, Number(row?.messages) || 0);
    if (used >= limit) {
      return { allowed: false, quota: { limit, used, remaining: 0, day, reset_at: resetAt(now) } };
    }
    db.prepare(
      `INSERT INTO usage_daily (user_id, day, messages, updated_at)
       VALUES (?, ?, 1, datetime('now'))
       ON CONFLICT(user_id, day) DO UPDATE SET
         messages = messages + 1,
         updated_at = datetime('now')`
    ).run(userId, day);
    const next = used + 1;
    return {
      allowed: true,
      quota: { limit, used: next, remaining: Math.max(0, limit - next), day, reset_at: resetAt(now) }
    };
  });
  return transaction();
}

export function refundMessage(db, userId, now = new Date()) {
  const day = utcDay(now);
  db.prepare(
    `UPDATE usage_daily SET messages = MAX(0, messages - 1), updated_at = datetime('now')
     WHERE user_id = ? AND day = ?`
  ).run(userId, day);
}

export function quotaMessage(quota) {
  return `You have reached today's free limit of ${quota.limit} messages. It resets at ${new Date(
    quota.reset_at
  ).toUTCString()}.`;
}
