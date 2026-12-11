import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { requestContext } from './middleware/requestContext.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { errorHandler, notFound } from './middleware/error.js';
import { createAuthRouter } from './routes/auth.js';
import { createResumeRouter } from './routes/resume.js';
import { createChatRouter } from './routes/chat.js';
import { createHistoryRouter } from './routes/history.js';
import { createWeaknessRouter } from './routes/weakness.js';
import { createStudyPlanRouter } from './routes/studyPlan.js';
import { createHealthRouter } from './routes/health.js';
import { createStatusRouter } from './routes/status.js';
import { createSettingsRouter } from './routes/settings.js';
import { createByokService } from './services/byok.js';
import { RequestQueue } from './services/requestQueue.js';
import { createPromptCache, createToolCache } from './services/cache.js';

export function createApp({ config, db, logger, rag, llm = null }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const byok = createByokService({ db, config });
  const queue = new RequestQueue({
    concurrency: config.chatConcurrency,
    maxQueue: config.chatQueueSize,
    timeoutMs: config.chatQueueTimeoutMs
  });
  const toolCache = createToolCache(config);
  const promptCache = createPromptCache(config);

  app.use(requestContext({ logger }));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://challenges.cloudflare.com', 'https://js.hcaptcha.com'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
          connectSrc: ["'self'", 'https://challenges.cloudflare.com', 'https://hcaptcha.com'],
          frameSrc: ["'self'", 'https://challenges.cloudflare.com', 'https://newassets.hcaptcha.com', 'https://hcaptcha.com'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null
        }
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
    })
  );

  if (config.corsOrigin) {
    const origins = config.corsOrigin
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    app.use(cors({ origin: origins, credentials: false }));
  }

  app.use(express.json({ limit: '1mb' }));

  const limiterOptions = {
    windowMs: config.rateLimitWindowMs,
    limit: config.rateLimitMax,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => !config.rateLimitEnabled,
    message: { error: 'Too many requests. Please slow down and try again shortly.' }
  };
  app.use('/api', rateLimit(limiterOptions));
  app.use(
    '/api/auth',
    rateLimit({
      ...limiterOptions,
      windowMs: config.authRateLimitWindowMs,
      limit: config.authRateLimitMax,
      message: { error: 'Too many authentication attempts. Try again in a few minutes.' }
    })
  );

  const authRequired = createAuthMiddleware({ db, config });
  const chatLimiter = rateLimit({
    ...limiterOptions,
    windowMs: config.chatRateLimitWindowMs,
    limit: config.chatRateLimitMax,
    keyGenerator: (req) => req.user?.id || 'anonymous',
    message: { error: 'You are sending messages too quickly. Wait a few seconds and try again.' }
  });

  const deps = { db, rag, config, authRequired, logger, llm, byok, queue, toolCache, promptCache };

  app.use('/api/health', createHealthRouter(deps));
  app.use('/api/status', createStatusRouter(deps));
  app.use('/api/settings', createSettingsRouter(deps));
  app.use('/api/auth', createAuthRouter(deps));
  app.use('/api/resume', createResumeRouter(deps));
  app.use('/api/chat', authRequired, chatLimiter, createChatRouter(deps));
  app.use('/api/history', createHistoryRouter(deps));
  app.use('/api/weakness', createWeaknessRouter(deps));
  app.use('/api/study-plan', createStudyPlanRouter(deps));

  app.use('/api', notFound);

  app.use(
    express.static(config.frontendDir, {
      index: 'index.html',
      extensions: ['html'],
      maxAge: config.isProduction ? '1h' : 0
    })
  );

  app.use((req, res, next) => {
    if (req.method !== 'GET' || path.extname(req.path)) return next();
    return res.sendFile(path.join(config.frontendDir, 'index.html'));
  });

  app.use(notFound);
  app.use(errorHandler({ logger, config }));

  return app;
}
