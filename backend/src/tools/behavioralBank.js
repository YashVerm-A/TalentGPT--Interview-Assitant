/**
 * Tool 4 — behavioral_bank
 * Builds STAR-format answer *templates* grounded in real resume chunks.
 * It never invents achievements: every prompt points back to retrieved text.
 */
import { z } from 'zod';
import { normalizeKey, truncate } from '../utils/text.js';

const TYPE_MAP = [
  {
    type: 'leadership',
    keys: ['leader', 'leadership', 'led', 'ownership', 'influence'],
    questions: [
      'Tell me about a time you led a team through a difficult situation.',
      'Describe a time you had to influence without authority.',
      'Tell me about a time you took ownership beyond your role.'
    ]
  },
  {
    type: 'conflict',
    keys: ['conflict', 'disagree', 'dispute', 'feedback', 'stakeholder'],
    questions: [
      'Tell me about a disagreement with a teammate and how you resolved it.',
      'Describe a time you received difficult feedback.',
      'Tell me about a time you aligned stakeholders with conflicting priorities.'
    ]
  },
  {
    type: 'failure',
    keys: ['failure', 'failed', 'mistake', 'regret', 'setback'],
    questions: [
      'Tell me about a time you failed.',
      'Describe a decision you regret and what you changed afterwards.',
      'Tell me about a project that did not go to plan.'
    ]
  },
  {
    type: 'teamwork',
    keys: ['team', 'collaborat', 'peer', 'support'],
    questions: [
      'Tell me about your most successful team project.',
      'Describe how you supported a teammate under pressure.',
      'Tell me about a time you relied on someone else’s expertise.'
    ]
  },
  {
    type: 'impact',
    keys: ['impact', 'result', 'achievement', 'metric', 'project'],
    questions: [
      'Walk me through your most impactful project.',
      'Tell me about a time you improved a metric that mattered.',
      'Describe something you built that is still used today.'
    ]
  },
  {
    type: 'general',
    keys: [],
    questions: [
      'Tell me about yourself.',
      'Walk me through your strongest project.',
      'Why are you a good fit for this role?'
    ]
  }
];

function resolveType(questionType = '', focus = '') {
  const haystack = normalizeKey(`${questionType} ${focus}`);
  for (const entry of TYPE_MAP) {
    if (entry.keys.some((key) => haystack.includes(key))) return entry;
  }
  return TYPE_MAP[TYPE_MAP.length - 1];
}

export const behavioralBankTool = {
  name: 'behavioral_bank',
  description:
    'Generate STAR-format (Situation, Task, Action, Result) answer templates grounded in the user’s resume. Use for behavioral questions about leadership, conflict, failure, teamwork or impact.',
  input_schema: {
    type: 'object',
    properties: {
      question_type: {
        type: 'string',
        description: 'Behavioral theme: leadership, conflict, failure, teamwork, impact or general.'
      },
      focus: { type: 'string', description: 'Optional focus, e.g. "pricing project" or "cross-team launch".' }
    },
    required: []
  },
  schema: z.object({
    question_type: z.string().max(80).optional(),
    focus: z.string().max(200).optional()
  }),
  async execute({ question_type = 'general', focus = '' }, ctx) {
    const entry = resolveType(question_type, focus);
    const query = `${entry.type} experience built led improved reduced launched project team result impact ${focus}`.trim();
    const result = await ctx.rag.search(ctx.userId, query, 3);
    const chunks = result.chunks || [];

    const templates = chunks.slice(0, 3).map((chunk, i) => ({
      question: entry.questions[i % entry.questions.length],
      resume_evidence: {
        excerpt: truncate(chunk.text, 500),
        chunk_index: chunk.index ?? chunk.chunk_index ?? null,
        score: Math.round((chunk.score ?? 0) * 10000) / 10000
      },
      star: {
        situation: 'Set the scene from the evidence above: team, timeline and why it mattered.',
        task: 'State your specific responsibility and the constraint you were under.',
        action: 'List 2–3 actions you personally took. Start each sentence with “I”.',
        result: 'Quantify the outcome (%, time, money, users) and what changed because of you.'
      },
      follow_ups: [
        'What was the hardest trade-off you made?',
        'What would you do differently with hindsight?',
        'How did you measure the result?'
      ]
    }));

    if (templates.length === 0) {
      templates.push({
        question: entry.questions[0],
        resume_evidence: null,
        star: {
          situation: 'Choose a real project or role; describe the context and stakes.',
          task: 'State your specific responsibility and constraints.',
          action: 'List 2–3 actions you personally took.',
          result: 'Quantify the outcome.'
        },
        follow_ups: ['What was the hardest part?', 'What did you learn?'],
        note: 'No resume is indexed yet, so this template is not grounded in your experience.'
      });
    }

    return {
      question_type: entry.type,
      focus: focus || null,
      resume_grounded: chunks.length > 0,
      templates,
      coaching_note:
        'Aim for 60–120 seconds per answer. Use the evidence excerpt as the source of truth; do not add achievements that are not in your resume.'
    };
  }
};
