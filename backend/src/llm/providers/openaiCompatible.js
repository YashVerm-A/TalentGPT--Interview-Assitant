/**
 * OpenAI-compatible chat-completions provider.
 *
 * Works with Groq, OpenRouter, Ollama's /v1 endpoint and any other service
 * that implements the chat-completions shape. It supports streaming text and
 * incrementally streamed tool-call arguments.
 */
import { LlmError, providerErrorFromResponse } from '../errors.js';
import { parseJsonObject, toOpenAiTools } from '../tools.js';
import { readSse, textFromOpenAiDelta } from '../sse.js';

function normalizeMessages(system, messages) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const message of messages) {
    if (message.role === 'assistant') {
      const entry = {
        role: 'assistant',
        content: message.content || null
      };
      if (message.toolCalls?.length) {
        entry.tool_calls = message.toolCalls.map((call, index) => ({
          id: call.id || `call_${index}`,
          type: 'function',
          function: {
            name: call.name,
            arguments:
              typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {})
          }
        }));
      }
      out.push(entry);
    } else if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: message.content ?? ''
      });
    } else {
      out.push({ role: 'user', content: String(message.content ?? '') });
    }
  }
  return out;
}

function normalizeFinish(reason, hasToolCalls) {
  if (hasToolCalls) return 'tool_use';
  if (reason === 'length' || reason === 'max_tokens') return 'length';
  if (reason === 'content_filter') return 'content_filter';
  return 'end';
}

function parseToolCalls(rawCalls, provider) {
  const calls = [];
  for (const call of rawCalls) {
    const name = call?.function?.name;
    if (!name) {
      throw new LlmError(`${provider} returned a tool call without a name.`, {
        provider,
        code: 'MALFORMED_TOOL_CALL',
        retryable: true
      });
    }
    const args = parseJsonObject(call.function?.arguments);
    if (args === undefined) {
      throw new LlmError(`${provider} returned malformed JSON tool arguments for ${name}.`, {
        provider,
        code: 'MALFORMED_TOOL_CALL',
        retryable: true
      });
    }
    calls.push({
      id: call.id || `${provider}-${name}-${calls.length + 1}`,
      name,
      arguments: args
    });
  }
  return calls;
}

export function createOpenAiCompatibleProvider({ name, settings, fetchImpl = globalThis.fetch }) {
  const baseUrl = String(settings.baseUrl || '').replace(/\/+$/, '');
  const model = settings.model || settings.defaultModel;
  const timeoutHint = settings.requestTimeoutMs;

  async function request({ system, messages, tools, maxTokens, signal, stream, onEvent = () => {} }) {
    if (!baseUrl) throw new LlmError(`${name} base URL is not configured.`, { provider: name });
    if (settings.requiresApiKey && !settings.apiKey) {
      throw new LlmError(`${name} API key is not configured.`, {
        provider: name,
        code: 'NOT_CONFIGURED'
      });
    }

    const headers = {
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
      ...(settings.extraHeaders || {})
    };
    if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;

    const body = {
      model,
      messages: normalizeMessages(system, messages),
      max_tokens: maxTokens || settings.maxOutputTokens || 2048,
      temperature: settings.temperature ?? 0.3,
      stream: Boolean(stream)
    };
    const toolSchemas = toOpenAiTools(tools);
    if (toolSchemas.length) {
      body.tools = toolSchemas;
      body.tool_choice = 'auto';
    }
    if (stream && settings.streamUsage) body.stream_options = { include_usage: true };

    let response;
    try {
      response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new LlmError(`${name} request failed: ${error.message}`, {
        provider: name,
        code: 'NETWORK_ERROR',
        retryable: true,
        cause: error
      });
    }

    if (!response.ok) {
      throw providerErrorFromResponse(name, response.status, await response.text().catch(() => ''));
    }

    if (!stream) {
      const payload = await response.json();
      const choice = payload.choices?.[0];
      const text = String(choice?.message?.content || '');
      const toolCalls = parseToolCalls(choice?.message?.tool_calls || [], name);
      return {
        text,
        toolCalls,
        stopReason: normalizeFinish(choice?.finish_reason, toolCalls.length > 0),
        usage: {
          input_tokens: payload.usage?.prompt_tokens || 0,
          output_tokens: payload.usage?.completion_tokens || 0
        },
        provider: name,
        model
      };
    }

    let text = '';
    let finishReason = '';
    let usage = { input_tokens: 0, output_tokens: 0 };
    const toolParts = new Map();

    await readSse(response, ({ data }) => {
      if (data === '[DONE]') return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      if (payload.error) {
        throw new LlmError(`${name} stream error: ${payload.error.message || 'unknown'}`, {
          provider: name,
          code: 'STREAM_ERROR',
          retryable: true
        });
      }
      if (payload.usage) {
        usage = {
          input_tokens: payload.usage.prompt_tokens || usage.input_tokens,
          output_tokens: payload.usage.completion_tokens || usage.output_tokens
        };
      }
      const choice = payload.choices?.[0];
      if (!choice) return;
      const delta = choice.delta || {};
      const chunkText = textFromOpenAiDelta(delta.content);
      if (chunkText) {
        text += chunkText;
        onEvent({ type: 'text', text: chunkText });
      }
      for (const part of delta.tool_calls || []) {
        const index = Number.isInteger(part.index) ? part.index : toolParts.size;
        const current = toolParts.get(index) || {
          id: '',
          type: 'function',
          function: { name: '', arguments: '' }
        };
        if (part.id) current.id = part.id;
        if (part.function?.name) current.function.name += part.function.name;
        if (part.function?.arguments) current.function.arguments += part.function.arguments;
        toolParts.set(index, current);
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    });

    const rawCalls = [...toolParts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => call)
      .filter((call) => call.function?.name);
    const toolCalls = parseToolCalls(rawCalls, name);

    for (const call of toolCalls) onEvent({ type: 'tool_call', ...call });
    return {
      text,
      toolCalls,
      stopReason: normalizeFinish(finishReason, toolCalls.length > 0),
      usage,
      provider: name,
      model,
      timeoutHint
    };
  }

  return {
    name,
    model,
    kind: 'openaiCompatible',
    settings,
    chat: request
  };
}
