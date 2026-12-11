import { Router } from 'express';
import { captchaPublicConfig } from '../services/captcha.js';

export function createHealthRouter({ db, rag, config, llm }) {
  const router = Router();

  router.get('/', async (req, res) => {
    let database = 'ok';
    try {
      db.prepare('SELECT 1').get();
    } catch {
      database = 'error';
    }

    const ragHealth = await rag.health().catch((error) => ({ ok: false, error: error.message }));
    const llmHealth = llm?.health ? llm.health() : null;
    const active = llmHealth?.available?.find((provider) => provider.name === llmHealth.active) || null;

    res.status(database === 'ok' ? 200 : 503).json({
      status: database === 'ok' ? 'ok' : 'degraded',
      version: '2.1.0',
      time: new Date().toISOString(),
      demo_mode: config.demoMode,
      model: active?.model || 'demo-agent',
      provider: active?.name || 'demo',
      database,
      rag: ragHealth,
      llm: llmHealth,
      features: {
        byok: Boolean(config.byokEnabled),
        consent_required: Boolean(config.requireConsent),
        captcha: captchaPublicConfig(config),
        daily_user_message_limit: config.dailyUserMessageLimit,
        queue: {
          concurrency: config.chatConcurrency,
          max_queue: config.chatQueueSize
        }
      }
    });
  });

  return router;
}
