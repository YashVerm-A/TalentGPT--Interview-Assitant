/**
 * Tool 8 — coaching_tip
 * Actionable, categorized delivery coaching from a curated knowledge base.
 */
import { z } from 'zod';
import { loadJson } from './_data.js';
import { normalizeKey } from '../utils/text.js';

const data = loadJson('../data/coaching.json');

const topicIndex = new Map();
for (const [key, topic] of Object.entries(data.topics)) {
  topicIndex.set(normalizeKey(key), key);
  for (const alias of topic.aliases) topicIndex.set(normalizeKey(alias), key);
}

const GENERAL = {
  topic: 'General interview delivery',
  summary:
    'Strong delivery is structured, specific and calm. Lead with the answer, support it with one example, then stop.',
  tips: [
    'Prepare a 60-second “tell me about yourself” with present, past and future.',
    'Use STAR for behavioral questions and finish on a quantified result.',
    'Pause instead of filling silence with “um” or “basically”.',
    'Ask a clarifying question when the scope is ambiguous.',
    'Prepare 3 questions about the team’s goals, challenges and success metrics.'
  ],
  exercise:
    'Record yourself answering one behavioral and one technical question, then score clarity, structure and evidence out of 5.',
  phrase: 'Let me give you the short version first, then the detail.'
};

function resolveTopic(topic) {
  const key = normalizeKey(topic);
  if (!key) return null;
  const exact = topicIndex.get(key);
  if (exact) return data.topics[exact];

  const tokens = new Set(key.split(' '));
  for (const [alias, canonical] of topicIndex.entries()) {
    if (alias.length < 3) continue;
    if (alias.split(' ').every((t) => tokens.has(t))) return data.topics[canonical];
  }
  return null;
}

export const coachingTipTool = {
  name: 'coaching_tip',
  description:
    'Get specific coaching on nervousness, confidence, answer length, technical explanation, body language or delivery. Use when the user asks how to sound better, manage nerves, or improve interview presence.',
  input_schema: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description:
          'Coaching topic: nervousness, confidence, answer_length, technical_explanation, body_language or delivery.'
      }
    },
    required: ['topic']
  },
  schema: z.object({ topic: z.string().min(2).max(120) }),
  async execute({ topic }) {
    const found = resolveTopic(topic);
    if (found) {
      return {
        source: 'knowledge_base',
        topic: found.topic,
        summary: found.summary,
        tips: found.tips,
        exercise: found.exercise,
        phrase: found.phrase,
        related_topics: Object.values(data.topics)
          .filter((t) => t.topic !== found.topic)
          .map((t) => t.topic)
      };
    }
    return {
      source: 'general',
      requested_topic: topic,
      ...GENERAL,
      available_topics: Object.values(data.topics).map((t) => t.topic)
    };
  }
};
