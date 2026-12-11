import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmRouter } from '../src/llm/index.js';
import { createOpenAiCompatibleProvider } from '../src/llm/providers/openaiCompatible.js';
import { createGeminiProvider } from '../src/llm/providers/gemini.js';
import { LlmError } from '../src/llm/errors.js';

function sse(frames) {
  return frames.map((frame) => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('');
}

function streamResponse(frames) {
  return new Response(sse(frames), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}

function providerSettings(overrides = {}) {
  return {
    order: ['first', 'second'],
    requestTimeoutMs: 5000,
    retry: { attemptsPerProvider: 2, backoffMs: 1, maxBackoffMs: 2 },
    circuitBreaker: { failureThreshold: 2, cooldownMs: 60_000 },
    providers: {
      first: {
        type: 'openaiCompatible',
        label: 'First',
        baseUrl: 'https://first.test/v1',
        apiKey: 'first-key',
        defaultModel: 'first-model',
        model: 'first-model',
        maxOutputTokens: 256,
        requiresApiKey: true,
        configured: true
      },
      second: {
        type: 'openaiCompatible',
        label: 'Second',
        baseUrl: 'https://second.test/v1',
        apiKey: 'second-key',
        defaultModel: 'second-model',
        model: 'second-model',
        maxOutputTokens: 256,
        requiresApiKey: true,
        configured: true
      }
    },
    ...overrides
  };
}

const okFrames = [
  { choices: [{ delta: { content: 'Hello ' } }] },
  { choices: [{ delta: { content: 'world' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
  '[DONE]'
];

test('openai-compatible adapter streams text, usage and normalized messages', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    return streamResponse(okFrames);
  };
  const provider = createOpenAiCompatibleProvider({
    name: 'groq',
    settings: providerSettings().providers.first,
    fetchImpl
  });

  const events = [];
  const result = await provider.chat({
    system: 'Be useful.',
    messages: [
      { role: 'user', content: 'Hi' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'rag_retrieval', arguments: { query: 'Python' } }]
      },
      { role: 'tool', toolCallId: 'call_1', name: 'rag_retrieval', content: '{"chunks":[]}', isError: false }
    ],
    tools: [{ name: 'rag_retrieval', description: 'Search', input_schema: { type: 'object', properties: {} } }],
    model: 'first-model',
    maxTokens: 128,
    stream: true,
    onEvent: (event) => events.push(event)
  });

  assert.equal(result.text, 'Hello world');
  assert.equal(result.stopReason, 'end');
  assert.deepEqual(result.usage, { input_tokens: 3, output_tokens: 2 });
  assert.equal(events.filter((event) => event.type === 'text').length, 2);

  const body = requests[0].body;
  assert.equal(body.model, 'first-model');
  assert.equal(body.max_tokens, 128);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[2].tool_calls[0].function.name, 'rag_retrieval');
  assert.equal(body.messages[3].role, 'tool');
  assert.equal(body.messages[3].tool_call_id, 'call_1');
  assert.equal(body.tools[0].function.name, 'rag_retrieval');
  assert.equal(requests[0].options.headers.authorization, 'Bearer first-key');
});

test('openai-compatible adapter parses streamed tool calls and rejects malformed arguments', async () => {
  const fetchImpl = async () =>
    streamResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_9',
                  function: { name: 'company_research', arguments: '{"company":' }
                }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: '"Google"}' } }]
            },
            finish_reason: 'tool_calls'
          }
        ]
      },
      '[DONE]'
    ]);
  const settings = { ...providerSettings().providers.first };
  settings.requiresApiKey = false;
  delete settings.apiKey;
  const provider = createOpenAiCompatibleProvider({ name: 'groq', settings, fetchImpl });

  const result = await provider.chat({
    messages: [{ role: 'user', content: 'Research Google' }],
    tools: [],
    stream: true
  });
  assert.equal(result.stopReason, 'tool_use');
  assert.deepEqual(result.toolCalls, [
    { id: 'call_9', name: 'company_research', arguments: { company: 'Google' } }
  ]);

  const badProvider = createOpenAiCompatibleProvider({
    name: 'groq',
    settings,
    fetchImpl: async () =>
      streamResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_bad', function: { name: 'rag_retrieval', arguments: '{"query":' } }
                ]
              }
            }
          ]
        },
        '[DONE]'
      ])
  });

  await assert.rejects(
    () => badProvider.chat({ messages: [{ role: 'user', content: 'x' }], stream: true }),
    (error) => error instanceof LlmError && error.code === 'MALFORMED_TOOL_CALL' && error.retryable
  );
});

test('gemini adapter normalizes contents, tools and function calls', async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, body: JSON.parse(options.body), headers: options.headers };
    return streamResponse([
      {
        candidates: [{ content: { parts: [{ text: 'Let me check.' }] } }]
      },
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'rag_retrieval', args: { query: 'Python' }, id: 'g1' } }] },
            finishReason: 'STOP'
          }
        ],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 4 }
      }
    ]);
  };
  const provider = createGeminiProvider({
    name: 'gemini',
    settings: {
      baseUrl: 'https://gemini.test/v1beta',
      apiKey: 'gemini-key',
      defaultModel: 'gemini-test',
      model: 'gemini-test',
      maxOutputTokens: 512
    },
    fetchImpl
  });

  const result = await provider.chat({
    system: 'System rules',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'g0', name: 'coaching_tip', arguments: { topic: 'confidence' } }] },
      { role: 'tool', toolCallId: 'g0', name: 'coaching_tip', content: '{"tip":"Breathe"}', isError: false }
    ],
    tools: [{ name: 'rag_retrieval', description: 'Search', input_schema: { type: 'object', properties: {} } }],
    stream: true
  });

  assert.equal(result.text, 'Let me check.');
  assert.equal(result.stopReason, 'tool_use');
  assert.equal(result.toolCalls[0].name, 'rag_retrieval');
  assert.deepEqual(result.toolCalls[0].arguments, { query: 'Python' });
  assert.deepEqual(result.usage, { input_tokens: 7, output_tokens: 4 });
  assert.match(captured.url, /models\/gemini-test:streamGenerateContent\?alt=sse/);
  assert.equal(captured.headers['x-goog-api-key'], 'gemini-key');
  assert.equal(captured.body.systemInstruction.parts[0].text, 'System rules');
  assert.equal(captured.body.contents.at(-1).parts[0].functionResponse.name, 'coaching_tip');
});

test('router retries a failing provider then fails over and reports the switch', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://first.test')) {
      return new Response('rate limited', { status: 429 });
    }
    return streamResponse(okFrames);
  };
  const router = createLlmRouter({ providerSettings: providerSettings(), fetchImpl, demoDelayMs: 0 });
  const events = [];

  const result = await router.chat({
    system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    onEvent: (event) => events.push(event)
  });

  assert.equal(result.provider, 'second');
  assert.equal(result.model, 'second-model');
  assert.equal(result.text, 'Hello world');
  assert.equal(calls.filter((url) => url.startsWith('https://first.test')).length, 2);
  assert.equal(result.attempts[0].provider, 'first');
  assert.equal(result.attempts[0].status, 429);

  const switched = events.find((event) => event.type === 'provider_switched');
  assert.ok(switched);
  assert.equal(switched.from, 'first');
  assert.equal(switched.to, 'second');
  assert.ok(events.filter((event) => event.type === 'text').every((event) => event.provider === 'second'));
  assert.equal(router.health().active, 'second');
  assert.equal(router.circuitState('first').open, true);
});

test('circuit breaker skips a provider after repeated failures and resets on success', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://first.test')) return new Response('boom', { status: 500 });
    return streamResponse(okFrames);
  };
  const router = createLlmRouter({ providerSettings: providerSettings(), fetchImpl, demoDelayMs: 0 });

  await router.chat({ messages: [{ role: 'user', content: 'one' }] });
  assert.equal(router.circuitState('first').open, true);
  assert.deepEqual(router.availableProviders(), ['second']);

  const callsBefore = calls.filter((url) => url.startsWith('https://first.test')).length;
  const second = await router.chat({ messages: [{ role: 'user', content: 'two' }] });
  assert.equal(second.provider, 'second');
  assert.equal(calls.filter((url) => url.startsWith('https://first.test')).length, callsBefore);

  const health = router.health();
  const first = health.available.find((entry) => entry.name === 'first');
  assert.equal(first.circuit_open, true);
  assert.equal(health.active, 'second');
});

test('router uses a per-user key for a provider without a shared key', async () => {
  const settings = providerSettings();
  settings.order = ['first'];
  settings.providers.first.apiKey = '';
  settings.providers.first.configured = false;
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(options.headers.authorization);
    return streamResponse(okFrames);
  };
  const router = createLlmRouter({ providerSettings: settings, fetchImpl, demoDelayMs: 0 });

  assert.equal(router.health().active, null);
  const result = await router.chat({
    messages: [{ role: 'user', content: 'hi' }],
    userKeys: { first: 'user-owned-key' }
  });
  assert.equal(result.provider, 'first');
  assert.equal(seen[0], 'Bearer user-owned-key');
});

test('router aborts promptly when the caller cancels', async () => {
  const fetchImpl = (url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    });
  const router = createLlmRouter({ providerSettings: providerSettings(), fetchImpl, demoDelayMs: 0 });
  const controller = new AbortController();
  const pending = router.chat({
    messages: [{ role: 'user', content: 'hi' }],
    signal: controller.signal
  });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError');
});
