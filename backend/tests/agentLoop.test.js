import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/agent/agentLoop.js';
import { createTestEnv, ingestSample, readFixture } from './helpers.js';

function fakeLlm(responses) {
  const calls = [];
  return {
    calls,
    async chat(params) {
      calls.push(params);
      const response = responses.shift();
      if (!response) throw new Error('No fake response left');
      if (response.text && typeof params.onEvent === 'function') {
        params.onEvent({ type: 'text', text: response.text, provider: 'fake', model: 'fake-1' });
      }
      return {
        text: response.text || '',
        toolCalls: response.toolCalls || [],
        stopReason: response.stopReason || 'end',
        usage: response.usage || { input_tokens: 0, output_tokens: 0 },
        provider: 'fake',
        model: 'fake-1'
      };
    }
  };
}

test('agent loop pairs assistant tool calls with tool results', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const llm = fakeLlm([
    {
      text: 'Let me retrieve that.',
      stopReason: 'tool_use',
      toolCalls: [
        { id: 'call_1', name: 'rag_retrieval', arguments: { query: 'Python', top_k: 2 } }
      ],
      usage: { input_tokens: 10, output_tokens: 5 }
    },
    {
      text: '## Grounded answer\nYou built Python services.',
      stopReason: 'end',
      usage: { input_tokens: 20, output_tokens: 15 }
    }
  ]);
  const events = [];

  const result = await runAgent({
    message: 'What is my Python experience?',
    ctx: env.ctx,
    llm,
    model: 'test-model',
    emit: (event, data) => events.push({ event, data })
  });

  assert.equal(result.text, '## Grounded answer\nYou built Python services.');
  assert.equal(llm.calls.length, 2);
  assert.equal(result.provider, 'fake');
  assert.equal(result.model, 'fake-1');

  const secondCall = llm.calls[1];
  assert.equal(secondCall.messages[1].role, 'assistant');
  assert.equal(secondCall.messages[1].toolCalls[0].id, 'call_1');
  assert.equal(secondCall.messages[2].role, 'tool');
  assert.equal(secondCall.messages[2].toolCallId, 'call_1');
  assert.match(secondCall.messages[2].content, /chunks/);

  assert.ok(events.some((entry) => entry.event === 'tool_call_start'));
  const toolResult = events.find((entry) => entry.event === 'tool_call_result');
  assert.ok(toolResult.data.latency_ms >= 1);
  assert.equal(toolResult.data.is_error, false);
  assert.equal(toolResult.data.provider, 'fake');
  assert.equal(toolResult.data.model, 'fake-1');
  assert.ok(events.some((entry) => entry.event === 'assistant_delta'));
  assert.ok(events.some((entry) => entry.event === 'final'));
  assert.equal(result.usage.input_tokens, 30);
  assert.equal(result.usage.output_tokens, 20);
  assert.equal(result.trace[0].provider, 'fake');
});

test('agent loop forces a final answer after the iteration cap', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  let toolCounter = 0;
  const llm = {
    calls: [],
    async chat(params) {
      this.calls.push(params);
      if (params.toolChoice === 'none') {
        return {
          text: 'Forced final answer.',
          toolCalls: [],
          stopReason: 'end',
          usage: { input_tokens: 1, output_tokens: 1 },
          provider: 'fake',
          model: 'fake-1'
        };
      }
      toolCounter += 1;
      return {
        text: '',
        toolCalls: [
          { id: `tool_${toolCounter}`, name: 'coaching_tip', arguments: { topic: 'confidence' } }
        ],
        stopReason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1 },
        provider: 'fake',
        model: 'fake-1'
      };
    }
  };

  const result = await runAgent({
    message: 'Keep using tools',
    ctx: env.ctx,
    llm,
    model: 'test-model',
    maxIterations: 2
  });

  assert.equal(result.text, 'Forced final answer.');
  assert.equal(llm.calls.length, 3);
  const forcedCall = llm.calls[2];
  assert.equal(forcedCall.toolChoice, 'none');
  assert.equal(forcedCall.tools.length, 0);
  const toolMessages = forcedCall.messages.filter((message) => message.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.ok(toolMessages.every((message) => message.toolCallId));
  const lastUser = forcedCall.messages.at(-1);
  assert.equal(lastUser.role, 'user');
  assert.match(lastUser.content, /tool-use limit/);
});

test('tool failures become is_error results instead of crashing', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const llm = fakeLlm([
    {
      stopReason: 'tool_use',
      toolCalls: [
        { id: 'call_fail', name: 'ats_scan', arguments: { job_description: readFixture('sample-jd.txt') } }
      ],
      usage: { input_tokens: 1, output_tokens: 1 }
    },
    { text: 'Upload a resume first.', stopReason: 'end' }
  ]);
  const events = [];

  const result = await runAgent({
    message: 'Run an ATS scan',
    ctx: env.ctx,
    llm,
    model: 'test-model',
    emit: (event, data) => events.push({ event, data })
  });

  assert.equal(result.text, 'Upload a resume first.');
  const toolMessage = llm.calls[1].messages.find((message) => message.role === 'tool');
  assert.equal(toolMessage.isError, true);
  assert.match(toolMessage.content, /No resume uploaded/);
  const resultEvent = events.find((entry) => entry.event === 'tool_call_result');
  assert.equal(resultEvent.data.is_error, true);
});

test('unknown tools and invalid arguments become graceful error results', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const llm = fakeLlm([
    {
      stopReason: 'tool_use',
      toolCalls: [
        { id: 'call_unknown', name: 'not_a_tool', arguments: {} },
        { id: 'call_bad', name: 'rag_retrieval', arguments: {} }
      ],
      usage: {}
    },
    { text: 'I could not retrieve that.', stopReason: 'end' }
  ]);

  await runAgent({ message: 'bad args', ctx: env.ctx, llm, model: 'test-model' });
  const toolMessages = llm.calls[1].messages.filter((message) => message.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.equal(toolMessages[0].isError, true);
  assert.match(toolMessages[0].content, /Tool unavailable/);
  assert.match(toolMessages[1].content, /Invalid arguments for rag_retrieval/);
});

test('weak-model argument repairs are applied before execution', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const llm = fakeLlm([
    {
      stopReason: 'tool_use',
      toolCalls: [
        {
          id: 'call_repair',
          name: 'rag_retrieval',
          arguments: { q: 'Python', topK: '2' }
        }
      ],
      usage: {}
    },
    { text: 'Repaired.', stopReason: 'end' }
  ]);
  const events = [];

  await runAgent({
    message: 'repaired args',
    ctx: env.ctx,
    llm,
    model: 'test-model',
    emit: (event, data) => events.push({ event, data })
  });

  const result = events.find((entry) => entry.event === 'tool_call_result');
  assert.equal(result.data.is_error, false);
  assert.equal(result.data.repaired, true);
  assert.ok(result.data.result.chunks.length >= 1);
});

test('demo mode runs real tools without an LLM', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const events = [];
  const result = await runAgent({
    message: 'Research Google for me and tell me their interview style',
    ctx: env.ctx,
    demo: true,
    demoDelayMs: 0,
    emit: (event, data) => events.push({ event, data })
  });

  const toolNames = events
    .filter((entry) => entry.event === 'tool_call_start')
    .map((entry) => entry.data.name);
  assert.ok(toolNames.includes('company_research'));
  assert.ok(toolNames.includes('rag_retrieval'));
  assert.match(result.text, /Google/);
  assert.equal(result.demo, true);
  assert.equal(result.provider, 'demo');
  assert.ok(events.some((entry) => entry.event === 'final'));
});

test('agent passes prior chat history to the model', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const llm = fakeLlm([{ text: 'Follow-up answer.', stopReason: 'end' }]);

  await runAgent({
    message: 'And what about Amazon?',
    history: [
      { role: 'user', content: 'Research Google' },
      { role: 'assistant', content: 'Google uses structured interviews.' }
    ],
    ctx: env.ctx,
    llm,
    model: 'test-model'
  });

  const messages = llm.calls[0].messages;
  assert.equal(messages.length, 3);
  assert.equal(messages[0].content, 'Research Google');
  assert.equal(messages[1].role, 'assistant');
  assert.equal(messages[2].content, 'And what about Amazon?');
});