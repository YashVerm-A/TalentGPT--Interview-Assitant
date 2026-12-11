/**
 * Agentic loop.
 *
 * The agent works with one provider-neutral message shape:
 *
 *   { role: 'user',      content: '...' }
 *   { role: 'assistant', content: '...', toolCalls: [{ id, name, arguments }] }
 *   { role: 'tool',      toolCallId, name, content: '<JSON>', isError }
 *
 * Every provider adapter converts that shape to/from its own wire format. The
 * loop keeps the pairing invariant, caps tool iterations, repairs weak-model
 * arguments, caches deterministic tools and forces a final answer at the cap.
 */
import { toolSchemas, executeToolRepairing } from '../tools/registry.js';
import { SYSTEM_PROMPT } from './systemPrompt.js';
import { createDemoProvider } from '../llm/providers/demo.js';
import { hashKey } from '../services/cache.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((message) => message && ['user', 'assistant'].includes(message.role))
    .map((message) => ({
      role: message.role,
      content: typeof message.content === 'string' ? message.content : ''
    }))
    .filter((message) => message.content.trim().length > 0)
    .slice(-20);
}

function addUsage(total, usage) {
  if (!usage) return total;
  total.input_tokens += usage.input_tokens || 0;
  total.output_tokens += usage.output_tokens || 0;
  return total;
}

function capResult(result, maxChars) {
  const json = JSON.stringify(result);
  if (json.length <= maxChars) return json;
  return JSON.stringify({
    truncated: true,
    note: `Tool result exceeded ${maxChars} characters.`,
    preview: json.slice(0, Math.max(0, maxChars - 200))
  });
}

function linkAbort(signal) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason || new DOMException('Aborted', 'AbortError'));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    controller,
    cleanup: () => signal?.removeEventListener('abort', onAbort)
  };
}

export async function runAgent({
  message,
  history = [],
  ctx,
  llm,
  emit = () => {},
  model,
  maxIterations = 5,
  systemPrompt = SYSTEM_PROMPT,
  maxToolResultChars = 12_000,
  timeoutMs = 120_000,
  signal,
  toolCache = null,
  demo = false,
  demoDelayMs = 6,
  userKeys = {}
}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  if (demo && !llm) {
    const demoProvider = createDemoProvider({ settings: { demoDelayMs } });
    llm = { chat: (params) => demoProvider.chat(params) };
  }
  if (!llm) throw new Error('No LLM configured. Set a provider API key, or include demo in LLM_PROVIDERS.');

  const messages = [...normalizeHistory(history), { role: 'user', content: message }];
  const usage = { input_tokens: 0, output_tokens: 0 };
  const trace = [];
  const providersUsed = new Set();
  let finalText = '';
  let iterations = 0;
  let provider = null;
  let resolvedModel = null;

  const resumeVersion = (() => {
    try {
      return ctx?.getResume?.()?.updated_at || 'no-resume';
    } catch {
      return 'no-resume';
    }
  })();

  async function callModel({ tools, toolChoice, iteration, label }) {
    const streamed = { text: '' };
    let callProvider = null;
    let callModelName = null;
    const linked = linkAbort(signal);
    let timeoutTimer;

    const work = llm.chat({
      system: systemPrompt,
      messages: messages.map((entry) => ({ ...entry })),
      tools,
      model,
      toolChoice,
      stream: true,
      signal: linked.signal,
      userKeys,
      onEvent: (event) => {
        if (event?.type === 'text') {
          streamed.text += event.text;
          callProvider = event.provider || callProvider;
          callModelName = event.model || callModelName;
          emit('assistant_delta', {
            text: event.text,
            iteration,
            provider: event.provider,
            model: event.model
          });
        } else if (event?.type === 'reset') {
          streamed.text = '';
          emit('assistant_reset', {
            iteration,
            reason: event.reason,
            provider: event.provider,
            model: event.model
          });
        } else if (event?.type === 'provider_switched') {
          callProvider = event.to;
          emit('provider_switched', { ...event, iteration });
        } else if (event?.type === 'provider_retry') {
          emit('provider_retry', { ...event, iteration });
        }
      }
    });

    const timeout = new Promise((_, reject) => {
      if (!timeoutMs || timeoutMs <= 0) return;
      timeoutTimer = setTimeout(() => {
        linked.controller.abort(new Error(`${label} timed out after ${timeoutMs}ms`));
        const error = new Error(`${label} timed out after ${timeoutMs}ms`);
        error.code = 'AGENT_TIMEOUT';
        reject(error);
      }, timeoutMs);
      timeoutTimer.unref?.();
    });

    let response;
    try {
      response = await Promise.race([work, timeout]);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (linked.signal.aborted && error?.name === 'AbortError') {
        const timeoutError = new Error(`${label} timed out after ${timeoutMs}ms`);
        timeoutError.code = 'AGENT_TIMEOUT';
        throw timeoutError;
      }
      throw error;
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      linked.cleanup();
    }

    const text = response.text || streamed.text;
    provider = response.provider || callProvider || provider;
    resolvedModel = response.model || callModelName || resolvedModel;
    if (provider) providersUsed.add(provider);
    addUsage(usage, response.usage);
    return { ...response, text };
  }

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    iterations = iteration;
    emit('iteration', { iteration, max: maxIterations });

    const response = await callModel({
      tools: toolSchemas,
      iteration,
      label: 'LLM request'
    });

    const toolCalls = Array.isArray(response.toolCalls) ? response.toolCalls : [];
    if (response.stopReason !== 'tool_use' || toolCalls.length === 0) {
      finalText = response.text;
      if (finalText) messages.push({ role: 'assistant', content: finalText });
      break;
    }

    messages.push({
      role: 'assistant',
      content: response.text || '',
      toolCalls: toolCalls.map((call) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments
      }))
    });

    for (const call of toolCalls) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const started = Date.now();
      let effectiveInput = call.arguments;
      emit('tool_call_start', {
        id: call.id,
        name: call.name,
        input: call.arguments,
        iteration,
        provider,
        model: resolvedModel
      });

      const cacheKey = toolCache
        ? `tool:${ctx?.userId || 'anon'}:${call.name}:${resumeVersion}:${hashKey(call.arguments || {})}`
        : null;
      let outcome;
      let cached = false;
      if (cacheKey) {
        const hit = toolCache.get(cacheKey);
        if (hit !== undefined) {
          cached = true;
          outcome = { ok: true, result: hit };
        }
      }
      if (!outcome) {
        outcome = await executeToolRepairing(call.name, call.arguments, ctx);
        if (outcome.ok) {
          effectiveInput = outcome.input;
          if (cacheKey) toolCache.set(cacheKey, outcome.result);
        }
      }

      const result = outcome.ok ? outcome.result : { error: outcome.error, code: outcome.code };
      const isError = !outcome.ok;
      const latency_ms = cached ? 1 : Math.max(1, Date.now() - started);

      emit('tool_call_result', {
        id: call.id,
        name: call.name,
        result,
        is_error: isError,
        latency_ms,
        iteration,
        provider,
        model: resolvedModel,
        cached,
        repaired: Boolean(outcome.repaired)
      });
      trace.push({
        id: call.id,
        name: call.name,
        input: effectiveInput,
        is_error: isError,
        latency_ms,
        provider,
        model: resolvedModel,
        cached,
        repaired: Boolean(outcome.repaired)
      });
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: capResult(result, maxToolResultChars),
        isError
      });
    }

    if (iteration === maxIterations) {
      messages.push({
        role: 'user',
        content:
          'You have reached the tool-use limit. Do not call more tools. Provide your best final answer now using the results above, and state any remaining uncertainty.'
      });
      const forced = await callModel({
        tools: [],
        toolChoice: 'none',
        iteration,
        label: 'Final answer'
      });
      finalText = forced.text;
      if (finalText) messages.push({ role: 'assistant', content: finalText });
      break;
    }
  }

  if (!finalText) {
    finalText =
      'I gathered the tool results but could not produce a final summary. Please try rephrasing your question or check the tool trace for details.';
  }

  emit('final', {
    text: finalText,
    iterations,
    usage,
    tool_calls: trace.length,
    provider,
    model: resolvedModel,
    providers_used: [...providersUsed],
    demo: Boolean(demo || provider === 'demo')
  });

  return {
    text: finalText,
    iterations,
    usage,
    trace,
    messages,
    provider,
    model: resolvedModel,
    providers: [...providersUsed],
    demo: Boolean(demo || provider === 'demo')
  };
}

export { sleep };
