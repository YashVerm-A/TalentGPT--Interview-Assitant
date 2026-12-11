/**
 * Optional Anthropic provider. Kept behind the same normalized interface so
 * existing Claude users can opt in with ANTHROPIC_API_KEY without changing
 * the agent loop or the frontend contract.
 */
import { LlmError, providerErrorFromResponse } from '../errors.js';
import { parseJsonObject, toAnthropicTools } from '../tools.js';
import { readSse } from '../sse.js';

function normalizeMessages(messages) {
  const out = [];
  let pendingToolResults = [];

  const flushToolResults = () => {
    if (!pendingToolResults.length) return;
    out.push({ role: 'user', content: pendingToolResults });
    pendingToolResults = [];
  };

  for (const message of messages) {
    if (message.role === 'tool') {
      const content = String(message.content ?? '');
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content,
        ...(message.isError ? { is_error: true } : {})
      });
      continue;
    }

    flushToolResults();

    if (message.role === 'assistant') {
      const blocks = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls || []) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.arguments || {}
        });
      }
      if (blocks.length) out.push({ role: 'assistant', content: blocks });
    } else {
      out.push({ role: 'user', content: String(message.content ?? '') });
    }
  }
  flushToolResults();
  return out;
}

function normalizeStop(reason, hasToolCalls) {
  if (hasToolCalls) return 'tool_use';
  if (reason === 'max_tokens') return 'length';
  if (reason === 'refusal') return 'content_filter';
  return 'end';
}

function parseToolCalls(blocks, provider) {
  const calls = [];
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    if (!block.name) {
      throw new LlmError(`${provider} returned a tool call without a name.`, {
        provider,
        code: 'MALFORMED_TOOL_CALL',
        retryable: true
      });
    }
    const args = parseJsonObject(block.input);
    if (args === undefined) {
      throw new LlmError(`${provider} returned malformed tool arguments for ${block.name}.`, {
        provider,
        code: 'MALFORMED_TOOL_CALL',
        retryable: true
      });
    }
    calls.push({
      id: block.id || `${provider}-${block.name}-${calls.length + 1}`,
      name: block.name,
      arguments: args
    });
  }
  return calls;
}

export function createAnthropicProvider({ name, settings, fetchImpl = globalThis.fetch }) {
  const baseUrl = String(settings.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  const model = settings.model || settings.defaultModel;

  async function request({ system, messages, tools, maxTokens, signal, stream, onEvent = () => {}, toolChoice }) {
    if (!settings.apiKey) {
      throw new LlmError(`${name} API key is not configured.`, {
        provider: name,
        code: 'NOT_CONFIGURED'
      });
    }

    const body = {
      model,
      max_tokens: maxTokens || settings.maxOutputTokens || 2048,
      system,
      messages: normalizeMessages(messages),
      stream: Boolean(stream)
    };
    if (tools.length) {
      body.tools = toAnthropicTools(tools);
      if (toolChoice === 'none') body.tool_choice = { type: 'none' };
    }

    let response;
    try {
      response = await fetchImpl(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
          'x-api-key': settings.apiKey,
          'anthropic-version': '2023-06-01'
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

    if (!stream) {
      const payload = await response.json();
      const blocks = payload.content || [];
      const text = blocks
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      const toolCalls = parseToolCalls(blocks, name);
      return {
        text,
        toolCalls,
        stopReason: normalizeStop(payload.stop_reason, toolCalls.length > 0),
        usage: {
          input_tokens: payload.usage?.input_tokens || 0,
          output_tokens: payload.usage?.output_tokens || 0
        },
        provider: name,
        model
      };
    }

    let text = '';
    let stopReason = '';
    let usage = { input_tokens: 0, output_tokens: 0 };
    const blocks = [];

    await readSse(response, ({ event, data }) => {
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      if (event === 'error' || payload.type === 'error') {
        throw new LlmError(`${name} stream error: ${payload.error?.message || 'unknown'}`, {
          provider: name,
          code: 'STREAM_ERROR',
          retryable: true
        });
      }
      if (payload.type === 'message_start') {
        usage = {
          input_tokens: payload.message?.usage?.input_tokens || 0,
          output_tokens: payload.message?.usage?.output_tokens || 0
        };
      } else if (payload.type === 'content_block_start') {
        const block = payload.content_block || {};
        blocks[payload.index] = block.type === 'tool_use'
          ? { type: 'tool_use', id: block.id, name: block.name, input: '' }
          : { type: block.type, text: block.text || '' };
        if (block.type === 'text' && block.text) {
          text += block.text;
          onEvent({ type: 'text', text: block.text });
        }
      } else if (payload.type === 'content_block_delta') {
        const delta = payload.delta || {};
        if (delta.type === 'text_delta' && delta.text) {
          text += delta.text;
          onEvent({ type: 'text', text: delta.text });
        } else if (delta.type === 'input_json_delta') {
          const block = blocks[payload.index];
          if (block) block.input += delta.partial_json || '';
        }
      } else if (payload.type === 'content_block_stop') {
        const block = blocks[payload.index];
        if (block?.type === 'tool_use') {
          const input = parseJsonObject(block.input);
          if (input === undefined) {
            throw new LlmError(`${name} returned malformed tool arguments for ${block.name}.`, {
              provider: name,
              code: 'MALFORMED_TOOL_CALL',
              retryable: true
            });
          }
          block.input = input;
        }
      } else if (payload.type === 'message_delta') {
        if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
        if (payload.usage) {
          usage = {
            input_tokens: usage.input_tokens,
            output_tokens: payload.usage.output_tokens || usage.output_tokens
          };
        }
      }
    });

    const toolCalls = parseToolCalls(blocks.filter(Boolean), name);
    for (const call of toolCalls) onEvent({ type: 'tool_call', ...call });
    return {
      text,
      toolCalls,
      stopReason: normalizeStop(stopReason, toolCalls.length > 0),
      usage,
      provider: name,
      model
    };
  }

  return { name, model, kind: 'anthropic', settings, chat: request };
}
