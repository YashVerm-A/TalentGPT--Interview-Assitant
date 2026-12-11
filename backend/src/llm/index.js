/**
 * Provider-agnostic LLM router with retry, failover and a circuit breaker.
 *
 * The rest of the application only sees:
 *   result = await llm.chat({ system, messages, tools, signal, onEvent })
 *   -> { text, toolCalls, stopReason, usage, provider, model }
 *
 * Failover order, retry counts, model names and cooldowns come from
 * `config/providers.json` plus environment overrides.
 */
import { AllProvidersFailedError, LlmError, isAbortError } from './errors.js';
import { createOpenAiCompatibleProvider } from './providers/openaiCompatible.js';
import { createGeminiProvider } from './providers/gemini.js';
import { createAnthropicProvider } from './providers/anthropic.js';
import { createDemoProvider } from './providers/demo.js';

function delay(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function withTimeoutSignal(signal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason || new DOMException('Aborted', 'AbortError'));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer =
    timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error(`Provider timed out after ${timeoutMs}ms`)), timeoutMs)
      : null;
  return {
    signal: controller.signal,
    timedOut: () => Boolean(timer) && controller.signal.aborted && !signal?.aborted,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}

function createProvider(name, settings, options) {
  if (settings.type === 'demo') {
    return createDemoProvider({ name, settings: { ...settings, demoDelayMs: options.demoDelayMs } });
  }
  if (settings.type === 'gemini') {
    return createGeminiProvider({ name, settings, fetchImpl: options.fetchImpl });
  }
  if (settings.type === 'anthropic') {
    return createAnthropicProvider({ name, settings, fetchImpl: options.fetchImpl });
  }
  return createOpenAiCompatibleProvider({ name, settings, fetchImpl: options.fetchImpl });
}

export function createLlmRouter({
  providerSettings,
  logger = console,
  fetchImpl = globalThis.fetch,
  demoDelayMs = 6
} = {}) {
  if (!providerSettings) throw new Error('createLlmRouter requires providerSettings');
  const options = { fetchImpl, demoDelayMs };
  const providerCache = new Map();
  const circuit = new Map();

  function providerFor(name, apiKeyOverride) {
    const settings = providerSettings.providers[name];
    if (!settings) return null;
    if (apiKeyOverride && settings.requiresApiKey) {
      return createProvider(name, { ...settings, apiKey: apiKeyOverride, configured: true }, options);
    }
    if (!providerCache.has(name)) providerCache.set(name, createProvider(name, settings, options));
    return providerCache.get(name);
  }

  function isUsable(name, userKeys = {}) {
    const settings = providerSettings.providers[name];
    if (!settings) return false;
    if (!settings.requiresApiKey) return true;
    return Boolean(settings.apiKey || userKeys[name]);
  }

  function circuitState(name) {
    const state = circuit.get(name);
    const now = Date.now();
    if (state?.openUntil && state.openUntil <= now) {
      circuit.delete(name);
      return { open: false, failures: 0 };
    }
    return {
      open: Boolean(state?.openUntil && state.openUntil > now),
      failures: state?.failures || 0,
      openUntil: state?.openUntil || null
    };
  }

  function recordFailure(name) {
    const state = circuit.get(name) || { failures: 0, openUntil: null };
    state.failures += 1;
    if (state.failures >= providerSettings.circuitBreaker.failureThreshold) {
      state.openUntil = Date.now() + providerSettings.circuitBreaker.cooldownMs;
      logger.warn?.('LLM provider circuit opened', {
        provider: name,
        failures: state.failures,
        cooldown_ms: providerSettings.circuitBreaker.cooldownMs
      });
    }
    circuit.set(name, state);
  }

  function recordSuccess(name) {
    circuit.delete(name);
  }

  function availableProviders(userKeys = {}, { includeOpen = false } = {}) {
    return providerSettings.order.filter((name) => {
      if (!isUsable(name, userKeys)) return false;
      if (!includeOpen && circuitState(name).open) return false;
      return true;
    });
  }

  function health(userKeys = {}) {
    return {
      order: [...providerSettings.order],
      available: providerSettings.order.map((name) => {
        const settings = providerSettings.providers[name];
        const state = circuitState(name);
        return {
          name,
          label: settings.label,
          kind: settings.type,
          model: settings.model || settings.defaultModel,
          configured: isUsable(name, userKeys),
          requires_api_key: Boolean(settings.requiresApiKey),
          circuit_open: state.open,
          failures: state.failures,
          free_tier: settings.freeTier || null,
          key_url: settings.keyUrl || null
        };
      }),
      active: availableProviders(userKeys)[0] || null,
      retry: providerSettings.retry,
      circuit_breaker: providerSettings.circuitBreaker
    };
  }

  async function chat({
    system,
    messages,
    tools = [],
    model,
    maxTokens,
    toolChoice,
    signal,
    stream = true,
    onEvent = () => {},
    userKeys = {}
  }) {
    const candidates = availableProviders(userKeys);
    const attempts = [];
    let previous = null;

    if (!candidates.length) {
      throw new AllProvidersFailedError(attempts);
    }

    for (const name of candidates) {
      const settings = providerSettings.providers[name];
      const provider = providerFor(name, userKeys[name]);
      if (!provider) continue;

      if (previous) {
        onEvent({
          type: 'provider_switched',
          from: previous,
          to: name,
          reason: attempts.at(-1)?.code || 'unavailable'
        });
      }
      previous = name;

      for (let attempt = 1; attempt <= providerSettings.retry.attemptsPerProvider; attempt += 1) {
        let sawOutput = false;
        const timeout = withTimeoutSignal(signal, providerSettings.requestTimeoutMs);

        try {
          const result = await provider.chat({
            system,
            messages,
            tools,
            model: model || settings.model || settings.defaultModel,
            maxTokens: maxTokens || settings.maxOutputTokens,
            toolChoice,
            stream,
            signal: timeout.signal,
            onEvent: (event) => {
              if (event?.type === 'text' && event.text) sawOutput = true;
              onEvent({ ...event, provider: name, model: resultModel(name, model) });
            }
          });
          recordSuccess(name);
          return {
            ...result,
            provider: name,
            model: result.model || model || settings.model || settings.defaultModel,
            attempts
          };
        } catch (error) {
          if (isAbortError(error) && signal?.aborted) throw error;
          const timedOut = timeout.timedOut();
          const normalized =
            error instanceof LlmError
              ? error
              : new LlmError(
                  timedOut ? `${name} timed out.` : `${name} request failed: ${error.message}`,
                  {
                    provider: name,
                    code: timedOut ? 'TIMEOUT' : 'PROVIDER_ERROR',
                    retryable: true,
                    cause: error
                  }
                );
          attempts.push({
            provider: name,
            code: normalized.code,
            status: normalized.status,
            retryable: normalized.retryable
          });
          recordFailure(name);

          const canRetry =
            attempt < providerSettings.retry.attemptsPerProvider && normalized.retryable && !signal?.aborted;
          if (!canRetry) break;

          if (sawOutput) {
            onEvent({
              type: 'reset',
              reason: normalized.code,
              provider: name,
              model: resultModel(name, model)
            });
          }
          onEvent({
            type: 'provider_retry',
            provider: name,
            attempt: attempt + 1,
            max: providerSettings.retry.attemptsPerProvider,
            reason: normalized.code
          });
          const backoff = Math.min(
            providerSettings.retry.backoffMs * 2 ** (attempt - 1),
            providerSettings.retry.maxBackoffMs
          );
          await delay(backoff, signal);
        } finally {
          timeout.cleanup();
        }
      }
    }

    logger.warn?.('All LLM providers failed', { attempts });
    throw new AllProvidersFailedError(attempts);
  }

  function resultModel(name, requestedModel) {
    const settings = providerSettings.providers[name];
    return requestedModel || settings?.model || settings?.defaultModel || '';
  }

  return {
    chat,
    health,
    availableProviders,
    circuitState,
    settings: providerSettings
  };
}
