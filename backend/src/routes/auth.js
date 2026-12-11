import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';
import { validate } from '../utils/validate.js';
import { issueToken, revokeSession } from '../services/tokenService.js';
import { getQuota } from '../services/quota.js';
import { verifyCaptcha } from '../services/captcha.js';

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128)
});

const registerSchema = credentialsSchema.extend({
  accept_privacy: z.boolean().optional(),
  captcha_token: z.string().max(4096).optional()
});

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128)
});

function publicUser(user, config) {
  return {
    id: user.id,
    email: user.email,
    created_at: user.created_at,
    consent_at: user.consent_at || null,
    consent_version: user.consent_version || null,
    consent_required: config.requireConsent,
    consent_current: Boolean(
      user.consent_at && (!config.consentVersion || user.consent_version === config.consentVersion)
    )
  };
}

export function createAuthRouter({ db, rag, config, authRequired, logger }) {
  const router = Router();

  router.post('/register', async (req, res) => {
    const input = validate(registerSchema, req.body);
    const { email, password } = input;

    if (Buffer.byteLength(password, 'utf8') > 72) {
      throw new AppError(400, 'Password is too long (bcrypt supports up to 72 bytes).');
    }
    if (config.requireConsent && input.accept_privacy !== true) {
      throw new AppError(400, 'Please accept the privacy notice before creating an account.', {
        code: 'CONSENT_REQUIRED'
      });
    }

    const captcha = await verifyCaptcha(config, input.captcha_token, req.ip);
    if (!captcha.ok) throw new AppError(400, captcha.error, { code: 'CAPTCHA_FAILED' });

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) throw new AppError(409, 'An account with this email already exists.');

    const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
    const user = {
      id: randomUUID(),
      email,
      password_hash: passwordHash,
      consent_at: input.accept_privacy ? new Date().toISOString() : null,
      consent_version: input.accept_privacy ? config.consentVersion : null,
      created_at: new Date().toISOString()
    };

    try {
      db.prepare(
        'INSERT INTO users (id, email, password_hash, consent_at, consent_version) VALUES (?, ?, ?, ?, ?)'
      ).run(user.id, user.email, user.password_hash, user.consent_at, user.consent_version);
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        throw new AppError(409, 'An account with this email already exists.');
      }
      throw error;
    }

    const { token, expiresAt } = issueToken({ db, config, user });
    logger.info('User registered', { userId: user.id, consent: Boolean(user.consent_at) });
    res.status(201).json({ token, expires_at: expiresAt, user: publicUser(user, config) });
  });

  router.post('/login', async (req, res) => {
    const { email, password } = validate(credentialsSchema, req.body);
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!row) throw new AppError(401, 'Invalid email or password.');

    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) throw new AppError(401, 'Invalid email or password.');

    const { token, expiresAt } = issueToken({ db, config, user: row });
    logger.info('User logged in', { userId: row.id });
    res.json({ token, expires_at: expiresAt, user: publicUser(row, config) });
  });

  router.get('/me', authRequired, (req, res) => {
    const resume = db.prepare('SELECT filename, chunk_count FROM resumes WHERE user_id = ?').get(req.user.id);
    res.json({
      user: publicUser(req.user, config),
      resume: resume ? { filename: resume.filename, chunk_count: resume.chunk_count } : null,
      quota: getQuota(db, req.user.id, config.dailyUserMessageLimit)
    });
  });

  router.post('/consent', authRequired, (req, res) => {
    const accepted = req.body?.accept_privacy !== false;
    if (!accepted) throw new AppError(400, 'Consent was not accepted.');
    db.prepare('UPDATE users SET consent_at = ?, consent_version = ? WHERE id = ?').run(
      new Date().toISOString(),
      config.consentVersion,
      req.user.id
    );
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    logger.info('User consent recorded', { userId: req.user.id, version: config.consentVersion });
    res.json({ user: publicUser(user, config) });
  });

  router.post('/logout', authRequired, (req, res) => {
    revokeSession(db, req.auth.sid);
    res.json({ ok: true });
  });

  router.delete('/account', authRequired, async (req, res) => {
    const { password } = validate(deleteAccountSchema, req.body);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!row) throw new AppError(401, 'Invalid or expired token.');
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) throw new AppError(401, 'Password is incorrect.');

    // Remove the RAG index first; the SQLite row cascades through every table.
    await rag.delete(req.user.id).catch((error) => {
      logger.warn('RAG index deletion during account deletion failed', {
        requestId: req.id,
        error: error.message
      });
    });
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    logger.info('User account deleted', { userId: req.user.id });
    res.json({ deleted: true });
  });

  return router;
}
