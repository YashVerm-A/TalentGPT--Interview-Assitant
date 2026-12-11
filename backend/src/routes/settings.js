/**
 * Settings: personal API keys (BYOK), privacy consent and account controls.
 * Saved keys are write-only: responses only ever include provider names and
 * timestamps, never the key or a masked prefix.
 */
import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';
import { validate } from '../utils/validate.js';
import { captchaPublicConfig } from '../services/captcha.js';

const keySchema = z.object({
  provider: z.string().trim().min(1).max(40),
  api_key: z.string().trim().min(8).max(4096)
});

export function createSettingsRouter({ config, authRequired, byok, llm, logger }) {
  const router = Router();

  function sanitizedProviders(userId) {
    const stored = new Map((byok?.listKeys(userId) || []).map((entry) => [entry.provider, entry]));
    return Object.entries(config.providerSettings.providers)
      .filter(([name]) => name !== 'demo')
      .map(([name, settings]) => ({
        name,
        label: settings.label,
        model: settings.model || settings.defaultModel,
        key_url: settings.keyUrl || null,
        requires_api_key: Boolean(settings.requiresApiKey),
        free_tier: settings.freeTier || null,
        configured: stored.has(name),
        updated_at: stored.get(name)?.updated_at || null
      }));
  }

  router.get('/', authRequired, (req, res) => {
    res.json({
      byok: { enabled: Boolean(byok?.enabled), providers: sanitizedProviders(req.user.id) },
      privacy: {
        version: config.consentVersion,
        accepted: Boolean(req.user.consent_at),
        current: Boolean(
          req.user.consent_at &&
            (!config.consentVersion || req.user.consent_version === config.consentVersion)
        )
      },
      captcha: captchaPublicConfig(config)
    });
  });

  router.post('/keys', authRequired, (req, res) => {
    const { provider, api_key: apiKey } = validate(keySchema, req.body);
    const settings = config.providerSettings.providers[provider];
    if (!settings || provider === 'demo') {
      throw new AppError(400, 'Unknown provider.');
    }
    if (/\s/.test(apiKey)) throw new AppError(400, 'API keys cannot contain whitespace.');
    byok.saveKey(req.user.id, provider, apiKey);
    logger.info('BYOK key saved', { userId: req.user.id, provider });
    res.json({
      saved: true,
      provider,
      providers: sanitizedProviders(req.user.id),
      llm: llm?.health ? llm.health(byok.keysForProviders(req.user.id, config.providerSettings.order)) : null
    });
  });

  router.delete('/keys/:provider', authRequired, (req, res) => {
    const provider = String(req.params.provider || '');
    if (!config.providerSettings.providers[provider]) throw new AppError(400, 'Unknown provider.');
    const deleted = byok.deleteKey(req.user.id, provider);
    logger.info('BYOK key deleted', { userId: req.user.id, provider });
    res.json({
      deleted,
      provider,
      providers: sanitizedProviders(req.user.id),
      llm: llm?.health ? llm.health(byok.keysForProviders(req.user.id, config.providerSettings.order)) : null
    });
  });

  return router;
}
