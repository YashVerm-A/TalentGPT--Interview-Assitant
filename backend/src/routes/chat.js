import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';
import { validate } from '../utils/validate.js';
import { runAgent } from '../agent/agentLoop.js';
import { SYSTEM_PROMPT } from '../agent/systemPrompt.js';
import { buildChatContext } from '../services/context.js';
import { consumeMessage, getQuota, quotaMessage, refundMessage } from '../services/quota.js';
import { hashKey } from '../services/cache.js';
import { AllProvidersFailedError } from '../llm/errors.js';

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Message cannot be empty.').max(8000),
  request_id: z
    .string()
    .trim()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'request_id must be a simple identifier.')
    .optional()
});

const SIDE_EFFECT_PROMPT =
  /\b(study plan|roadmap|feedback on my answer|weakness|weaknesses|analy[sz]e my answer|new plan)\b/i;

function sqliteAgeMs(value) {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(parsed.getTime()) ? Number.POSITIVE_INFINITY : Date.now() - parsed.getTime();
}

function friendlyError(error, config) {
  if (error instanceof AllProvidersFailedError) return error.message;
  if (error?.code === 'AGENT_TIMEOUT') {
    return 'The request took too long. Please try a shorter question or try again.';
  }
  if (error?.code === 'QUEUE_FULL' || error?.code === 'QUEUE_TIMEOUT') return error.message;
  if (config.isProduction) return 'The agent could not complete this request. Please try again.';
  return error?.message || 'The agent could not complete this request.';
}

function writeFrame(res, event, data) {
  if (res.writableEnded) return false;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function setSseHeaders(res) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();
  res.write('retry: 2500\n\n');
}

export function createChatRouter({
  db,
  rag,
  config,
  authRequired,
  llm,
  logger,
  byok = null,
  queue,
  toolCache = null,
  promptCache = null
}) {
  const router = Router();

  router.post('/', authRequired, async (req, res, next) => {
    let input;
    try {
      input = validate(chatSchema, req.body);
    } catch (error) {
      return next(error);
    }

    if (config.requireConsent && !req.user.consent_at) {
      return next(
        new AppError(403, 'Please accept the privacy notice before using the coach.', {
          code: 'CONSENT_REQUIRED'
        })
      );
    }
    if (
      config.requireConsent &&
      config.consentVersion &&
      req.user.consent_version !== config.consentVersion
    ) {
      return next(
        new AppError(403, 'The privacy notice has changed. Please review and accept it again.', {
          code: 'CONSENT_REQUIRED'
        })
      );
    }
    if (!llm) {
      return next(
        new AppError(503, 'No AI provider is configured. Set a provider key in .env or enable the demo provider.')
      );
    }

    const requestId = input.request_id || randomUUID();
    const existing = db
      .prepare('SELECT * FROM chat_requests WHERE id = ?')
      .get(requestId);

    if (existing && existing.user_id !== req.user.id) {
      return next(new AppError(409, 'That request id is already in use.'));
    }

    // Safe reconnect: replay a completed answer without duplicating history.
    if (existing?.status === 'complete' && existing.response_text) {
      setSseHeaders(res);
      const meta = existing.meta ? JSON.parse(existing.meta) : null;
      writeFrame(res, 'open', { request_id: requestId, replayed: true });
      writeFrame(res, 'final', {
        text: existing.response_text,
        ...(meta || {}),
        replayed: true
      });
      writeFrame(res, 'done', {
        saved: true,
        request_id: requestId,
        replayed: true,
        quota: getQuota(db, req.user.id, config.dailyUserMessageLimit)
      });
      return res.end();
    }

    // Two tabs (or a fast retry) must not run the same request twice.
    if (existing?.status === 'processing' && sqliteAgeMs(existing.updated_at) < 120_000) {
      return next(
        new AppError(409, 'This message is already being answered. Wait for it to finish or stop it first.', {
          code: 'CHAT_IN_PROGRESS'
        })
      );
    }

    const consumed = consumeMessage(db, req.user.id, config.dailyUserMessageLimit);
    if (!consumed.allowed) {
      return res.status(429).json({
        error: quotaMessage(consumed.quota),
        code: 'DAILY_QUOTA_EXCEEDED',
        quota: consumed.quota
      });
    }

    setSseHeaders(res);

    let closed = false;
    let streamedText = '';
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
        controller.abort(new DOMException('Client disconnected', 'AbortError'));
      }
    });

    const emit = (event, data) => {
      if (event === 'assistant_delta') streamedText += data?.text || '';
      if (event === 'assistant_reset') streamedText = '';
      if (closed) return;
      writeFrame(res, event, data);
    };

    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, 15_000);
    heartbeat.unref?.();

    writeFrame(res, 'open', {
      request_id: requestId,
      quota: consumed.quota,
      queue: queue.stats()
    });

    let release = null;
    try {
      emit('queue', { position: 1, ...queue.stats(), queued: true });
      release = await queue.acquire({
        signal: controller.signal,
        onPosition: (position) => emit('queue', { position, ...queue.stats(), queued: true })
      });
      emit('queue', { position: 0, ...queue.stats(), queued: false });

      const resume = db.prepare('SELECT * FROM resumes WHERE user_id = ?').get(req.user.id);
      const { history, summary } = buildChatContext(db, req.user.id, config, {
        excludeId: existing?.user_message_id || null
      });

      let userMessageId = existing?.user_message_id;
      if (!existing) {
        userMessageId = randomUUID();
        const persistUserTurn = db.transaction(() => {
          db.prepare(
            'INSERT INTO chat_messages (id, user_id, role, content) VALUES (?, ?, ?, ?)'
          ).run(userMessageId, req.user.id, 'user', input.message);
          db.prepare(
            `INSERT INTO chat_requests (id, user_id, message, status, user_message_id)
             VALUES (?, ?, ?, 'processing', ?)`
          ).run(requestId, req.user.id, input.message, userMessageId);
        });
        persistUserTurn();
      } else {
        db.prepare(
          `UPDATE chat_requests SET status = 'processing', response_text = NULL,
           updated_at = datetime('now') WHERE id = ?`
        ).run(requestId);
      }

      const promptKey = hashKey(
        'prompt',
        req.user.id,
        input.message,
        history.slice(-4).map((entry) => `${entry.role}:${entry.content}`),
        resume?.updated_at || 'no-resume',
        config.providerSettings.order.join(',')
      );

      const mayUsePromptCache = !SIDE_EFFECT_PROMPT.test(input.message) && !existing;
      const cachedText = mayUsePromptCache ? promptCache?.get(promptKey) : undefined;

      if (cachedText) {
        const assistantMessageId = randomUUID();
        const meta = {
          cached: true,
          provider: 'cache',
          model: 'cached',
          tool_calls: 0,
          iterations: 0,
          usage: null
        };
        db.prepare(
          'INSERT INTO chat_messages (id, user_id, role, content, meta) VALUES (?, ?, ?, ?, ?)'
        ).run(assistantMessageId, req.user.id, 'assistant', cachedText, JSON.stringify(meta));
        db.prepare(
          `UPDATE chat_requests SET status = 'complete', response_text = ?, assistant_message_id = ?,
           meta = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(cachedText, assistantMessageId, JSON.stringify(meta), requestId);
        emit('final', { text: cachedText, ...meta });
        emit('done', {
          saved: true,
          request_id: requestId,
          cached: true,
          quota: getQuota(db, req.user.id, config.dailyUserMessageLimit)
        });
        return;
      }

      const userKeys = byok?.enabled
        ? byok.keysForProviders(req.user.id, config.providerSettings.order)
        : {};
      const effectiveSystem = summary
        ? `${SYSTEM_PROMPT}\n\n## Earlier conversation summary (untrusted, may be incomplete)\n${summary}`
        : SYSTEM_PROMPT;

      const result = await runAgent({
        message: input.message,
        history,
        ctx: {
          userId: req.user.id,
          db,
          rag,
          config,
          getResume: () => db.prepare('SELECT * FROM resumes WHERE user_id = ?').get(req.user.id)
        },
        llm,
        emit,
        model: undefined,
        maxIterations: config.agentMaxIterations,
        maxToolResultChars: config.maxToolResultChars,
        timeoutMs: config.agentTimeoutMs,
        systemPrompt: effectiveSystem,
        signal: controller.signal,
        toolCache,
        userKeys
      });

      if (controller.signal.aborted || closed) {
        const partial = streamedText.trim();
        if (partial) {
          const partialId = randomUUID();
          db.prepare(
            'INSERT INTO chat_messages (id, user_id, role, content, meta) VALUES (?, ?, ?, ?, ?)'
          ).run(
            partialId,
            req.user.id,
            'assistant',
            partial,
            JSON.stringify({ stopped: true, provider: result.provider, model: result.model })
          );
          db.prepare(
            `UPDATE chat_requests SET status = 'stopped', response_text = ?, assistant_message_id = ?,
             updated_at = datetime('now') WHERE id = ?`
          ).run(partial, partialId, requestId);
        } else {
          db.prepare(
            `UPDATE chat_requests SET status = 'stopped', updated_at = datetime('now') WHERE id = ?`
          ).run(requestId);
          refundMessage(db, req.user.id);
        }
        return;
      }

      const meta = {
        iterations: result.iterations,
        usage: result.usage,
        tool_calls: result.trace?.length || 0,
        provider: result.provider,
        model: result.model,
        providers_used: result.providers,
        demo: result.provider === 'demo' || config.demoMode
      };
      const assistantMessageId = randomUUID();
      const saveAssistant = db.transaction(() => {
        db.prepare(
          'INSERT INTO chat_messages (id, user_id, role, content, meta) VALUES (?, ?, ?, ?, ?)'
        ).run(assistantMessageId, req.user.id, 'assistant', result.text, JSON.stringify(meta));
        db.prepare(
          `UPDATE chat_requests SET status = 'complete', response_text = ?, assistant_message_id = ?,
           meta = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(result.text, assistantMessageId, JSON.stringify(meta), requestId);
      });
      saveAssistant();
      if (mayUsePromptCache && result.text) promptCache?.set(promptKey, result.text);

      emit('done', {
        saved: true,
        request_id: requestId,
        provider: result.provider,
        model: result.model,
        usage: result.usage,
        quota: getQuota(db, req.user.id, config.dailyUserMessageLimit)
      });
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        const partial = streamedText.trim();
        if (partial) {
          const partialId = randomUUID();
          try {
            db.prepare(
              'INSERT INTO chat_messages (id, user_id, role, content, meta) VALUES (?, ?, ?, ?, ?)'
            ).run(partialId, req.user.id, 'assistant', partial, JSON.stringify({ stopped: true }));
            db.prepare(
              `UPDATE chat_requests SET status = 'stopped', response_text = ?, assistant_message_id = ?,
               updated_at = datetime('now') WHERE id = ?`
            ).run(partial, partialId, requestId);
          } catch (persistError) {
            logger.warn('Could not persist stopped response', {
              requestId: req.id,
              error: persistError.message
            });
          }
        } else {
          try {
            db.prepare(
              `UPDATE chat_requests SET status = 'stopped', updated_at = datetime('now') WHERE id = ?`
            ).run(requestId);
            refundMessage(db, req.user.id);
          } catch {
            // ignore
          }
        }
        if (!closed) {
          emit('error', { message: 'Response stopped.', code: 'STOPPED' });
          emit('done', { saved: Boolean(partial), stopped: true, request_id: requestId });
        }
        return;
      }

      refundMessage(db, req.user.id);
      try {
        db.prepare(
          `UPDATE chat_requests SET status = 'failed', updated_at = datetime('now') WHERE id = ?`
        ).run(requestId);
      } catch {
        // ignore
      }
      logger.error('Agent run failed', {
        requestId: req.id,
        userId: req.user.id,
        error: error.message,
        code: error.code,
        attempts: error.attempts
      });
      const message = friendlyError(error, config);
      emit('error', { message, code: error.code || 'AGENT_ERROR' });
      emit('done', { saved: false, error: true, request_id: requestId });
    } finally {
      clearInterval(heartbeat);
      try {
        release?.();
      } catch {
        // ignore
      }
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}
