/**
 * Deterministic demo provider.
 *
 * This is a real provider in the failover chain: it chooses tools with the
 * same planner used by the original demo agent, lets the agent loop execute
 * the real tools, and then composes a deterministic answer from the results.
 * It never pretends to be a live language model.
 */
import { planDemoTools, synthesizeDemoAnswer } from '../../agent/demoMode.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastUserMessage(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && typeof message.content === 'string') return message;
  }
  return null;
}

function toolResultsAfter(messages, userIndex) {
  return messages
    .slice(userIndex + 1)
    .filter((message) => message.role === 'tool')
    .map((message) => {
      let result;
      try {
        result = JSON.parse(message.content);
      } catch {
        result = message.content;
      }
      return { name: message.name, result, is_error: Boolean(message.isError) };
    });
}

export function createDemoProvider({ name = 'demo', settings = {}, fetchImpl } = {}) {
  void fetchImpl;
  const model = settings.model || settings.defaultModel || 'demo-agent';
  const delayMs = Number.isFinite(settings.demoDelayMs) ? settings.demoDelayMs : 6;

  return {
    name,
    model,
    kind: 'demo',
    settings,
    async chat({ messages, onEvent = () => {} }) {
      const user = lastUserMessage(messages);
      const userIndex = user ? messages.lastIndexOf(user) : messages.length - 1;
      const text = user?.content || '';
      const results = toolResultsAfter(messages, userIndex);

      if (results.length === 0) {
        const plan = planDemoTools(text).slice(0, 3);
        const toolCalls = plan.map((step, index) => ({
          id: `demo-${step.name}-${index + 1}`,
          name: step.name,
          arguments: step.input || {}
        }));
        return {
          text: '',
          toolCalls,
          stopReason: toolCalls.length ? 'tool_use' : 'end',
          usage: null,
          provider: name,
          model
        };
      }

      const answer = synthesizeDemoAnswer(text, results);
      const words = answer.split(/(\s+)/);
      for (let index = 0; index < words.length; index += 8) {
        onEvent({ type: 'text', text: words.slice(index, index + 8).join('') });
        if (delayMs > 0) await sleep(Math.max(1, Math.floor(delayMs / 2)));
      }
      return {
        text: answer,
        toolCalls: [],
        stopReason: 'end',
        usage: null,
        provider: name,
        model
      };
    }
  };
}
