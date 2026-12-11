import jwt from 'jsonwebtoken';

/**
 * JWT middleware. Verifies the signature, then checks the server-side session
 * so logout and token revocation actually work. Never reveals why auth failed.
 */
export function createAuthMiddleware({ db, config }) {
  return function authRequired(req, res, next) {
    const header = req.get('authorization') || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const token = header.slice(7).trim();
    try {
      const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
      if (!payload?.sid || !payload?.sub) throw new Error('Malformed token');
      const session = db
        .prepare('SELECT id, user_id, expires_at, revoked FROM sessions WHERE id = ?')
        .get(payload.sid);
      if (!session || session.revoked) throw new Error('Revoked session');
      if (new Date(session.expires_at).getTime() <= Date.now()) throw new Error('Expired session');
      const user = db
        .prepare('SELECT id, email, created_at, consent_at, consent_version FROM users WHERE id = ?')
        .get(payload.sub);
      if (!user) throw new Error('Missing user');
      req.user = user;
      req.auth = { sid: payload.sid };
      return next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token.' });
    }
  };
}
