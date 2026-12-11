import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

/** Create a revocable server-side session and a matching JWT. */
export function issueToken({ db, config, user }) {
  const sid = randomUUID();
  const token = jwt.sign(
    { sub: user.id, email: user.email, sid },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn, algorithm: 'HS256' }
  );
  const decoded = jwt.decode(token);
  const expSeconds = decoded?.exp || Math.floor(Date.now() / 1000) + 3600;
  const expiresAt = new Date(expSeconds * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').run(sid, user.id, expiresAt);
  return { token, sid, expiresAt };
}

export function revokeSession(db, sid) {
  if (!sid) return;
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(sid);
}
