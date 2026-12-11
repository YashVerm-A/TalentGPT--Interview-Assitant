/**
 * Authenticated runtime status for the UI: provider chain, quota, queue depth
 * and cache counters. No keys, resume text or chat content is returned.
 */
import { Router } from 'express';
import { getQuota } from '../services/quota.js';
import { captchaPublicConfig } from '../services/captcha.js';

export function createStatusRouter({
  db,
  config,
  authRequired,
  llm,
  queue,
  byok,
  toolCache,
  promptCache
}) {
  const router = Router();

  router.get('/', authRequired, (req, res) => {
    const userKeys = byok?.enabled
      ? byok.keysForProviders(req.user.id, config.providerSettings.order)
      : {};
    res.json({
      llm: llm?.health ? llm.health(userKeys) : null,
      demo_mode: config.demoMode,
      quota: getQuota(db, req.user.id, config.dailyUserMessageLimit),
      queue: queue.stats(),
      cache: {
        tools: toolCache?.stats?.() || null,
        prompts: promptCache?.stats?.() || null
      },
      byok: {
        enabled: Boolean(byok?.enabled),
        configured: byok?.listKeys(req.user.id) || []
      },
      consent: {
        required: config.requireConsent,
        version: config.consentVersion,
        accepted: Boolean(req.user.consent_at),
        current: Boolean(
          req.user.consent_at && (!config.consentVersion || req.user.consent_version === config.consentVersion)
        )
      },
      captcha: captchaPublicConfig(config)
    });
  });

  return router;
}
