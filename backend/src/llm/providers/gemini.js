/**
 * Google Gemini REST provider.
 *
 * Uses `streamGenerateContent?alt=sse` for token streaming and the same
 * normalized message/tool shape as every other adapter.
 */
import { LlmError, providerErrorFromResponse } from '../errors.js';
import { toGeminiTools } from '../tools.js';
import { readSse } from '../sse.js';

function normalizeContents(messages) {
  const contents = [];

  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last && last.role === role && role === 'user') last.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const message of messages) {
    if (message.role === 'assistant') {
      const parts = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls || []) {
        parts.push({
          functionCall: {
            name: call.name,
            args: call.arguments || {},
            ...(call.id ? { id: call.id } : {})
          }
        });
      }
      push('model', parts);
    } else if (message.role === 'tool') {
      let response;
      try {
        response = { result: JSON.parse(message.content) };
      } catch {
        response = { result: String(message.content ?? '') };
      }
      if (message.isError) response = { error: response.result };
      push('user', [
        {
          functionResponse: {
            name: message.name,
            response,
            ...(message.toolCallId ? { id: message.toolCallId } : {})
          }
        }
      ]);
    } else {
      push('user', [{ text: String(message.content ?? '') }]);
    }
  }
  return contents;
}

function normalizeStop(reason, hasToolCalls) {
  if (hasToolCalls) return 'tool_use';
  if (reason === 'MAX_TOKENS') return 'length';
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(reason)) return 'content_filter';
  return 'end';
}

function usageFrom(payload, previous) {
  const meta = payload?.usageMetadata;
  if (!meta) return previous;
  return {
    input_tokens: meta.promptTokenCount || previous.input_tokens,
    output_tokens: meta.candidatesTokenCount || previous.output_tokens
  };
}

export function createGeminiProvider({ name, settings, fetchImpl = globalThis.fetch }) {
  const baseUrl = String(settings.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = settings.model || settings.defaultModel;

  async function request({ system, messages, tools, maxTokens, signal, stream, onEvent = () => {} }) {
    if (!settings.apiKey) {
      throw new LlmError(`${name} API key is not configured.`, {
        provider: name,
        code: 'NOT_CONFIGURED'
      });
    }

    const geminiTools = toGeminiTools(tools);
    const body = {
      contents: normalizeContents(messages),
      generationConfig: {
        maxOutputTokens: maxTokens || settings.maxOutputTokens || 2048,
        temperature: settings.temperature ?? 0.3
      },
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(geminiTools ? { tools: geminiTools, toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {})
    };

    const suffix = stream ? ':streamGenerateContent?alt=sse' : ':generateContent';
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}${suffix}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
          'x-goog-api-key': settings.apiKey
        },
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

    let text = '';
    let finishReason = '';
    let usage = { input_tokens: 0, output_tokens: 0 };
    const toolCalls = [];

    const consumeCandidate = (payload) => {
      usage = usageFrom(payload, usage);
      const candidate = payload.candidates?.[0];
      if (!candidate) return;
      if (candidate.finishReason) finishReason = candidate.finishReason;
      for (const part of candidate.content?.parts || []) {
        if (typeof part.text === 'string' && part.text) {
          text += part.text;
          onEvent({ type: 'text', text: part.text });
        }
        if (part.functionCall) {
          const call = {
            id:
              part.functionCall.id ||
              `${name}-${part.functionCall.name}-${toolCalls.length + 1}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args || {}
          };
          toolCalls.push(call);
          onEvent({ type: 'tool_call', ...call });
        }
      }
    };

    if (!stream) {
      const payload = await response.json();
      consumeCandidate(payload);
    } else {
      await readSse(response, ({ data }) => {
        if (!data || data === '[DONE]') return;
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
        consumeCandidate(payload);
      });
    }

    const malformed = toolCalls.find(
      (call) => !call.name || typeof call.arguments !== 'object' || call.arguments === null
    );
    if (malformed) {
      throw new LlmError(`${name} returned a malformed tool call.`, {
        provider: name,
        code: 'MALFORMED_TOOL_CALL',
        retryable: true
      });
    }

    return {
      text,
      toolCalls,
      stopReason: normalizeStop(finishReason, toolCalls.length > 0),
      usage,
      provider: name,
      model
    };
  }

  return { name, model, kind: 'gemini', settings, chat: request };
}
