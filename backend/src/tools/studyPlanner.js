/**
 * Tool 5 — study_planner
 * Produces a day-by-day preparation checklist and persists it so the UI can
 * track checkbox state across sessions.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const TRACKS = [
  {
    keys: ['frontend', 'front end', 'react', 'ui ', 'web developer'],
    label: 'Frontend engineering',
    topics: [
      'JavaScript internals and async patterns',
      'React component and state design',
      'Browser performance and accessibility',
      'Data structures for UI problems',
      'Frontend system design',
      'Testing and CI for frontend',
      'Resume project deep-dive',
      'Behavioral STAR stories',
      'Mock interviews'
    ]
  },
  {
    keys: ['data scien', 'machine learning', ' ml ', ' ai ', 'deep learning', 'data analyst'],
    label: 'Data and ML',
    topics: [
      'Statistics and experimentation',
      'ML fundamentals and model evaluation',
      'SQL and data modeling',
      'Feature engineering and deployment',
      'Case-study and metric design',
      'Resume project deep-dive',
      'Behavioral STAR stories',
      'Mock interviews'
    ]
  },
  {
    keys: ['product manager', 'product owner', ' pm '],
    label: 'Product management',
    topics: [
      'Product sense and user problems',
      'Metrics and experimentation',
      'Prioritization frameworks',
      'Estimation and trade-offs',
      'Stakeholder communication',
      'Resume project deep-dive',
      'Behavioral STAR stories',
      'Mock interviews'
    ]
  },
  {
    keys: ['devops', 'sre', 'platform', 'cloud', 'reliability'],
    label: 'DevOps and reliability',
    topics: [
      'Linux, networking and troubleshooting',
      'Containers and Kubernetes',
      'CI/CD and infrastructure as code',
      'Observability and incident response',
      'System design for reliability',
      'Resume project deep-dive',
      'Behavioral STAR stories',
      'Mock interviews'
    ]
  },
  {
    keys: ['software', 'sde', 'swe', 'backend', 'full stack', 'engineer', 'developer', 'programmer'],
    label: 'Software engineering',
    topics: [
      'Data structures and algorithm patterns',
      'System design fundamentals',
      'Language internals and concurrency',
      'Databases and SQL',
      'OS and networking essentials',
      'Resume project deep-dive',
      'Behavioral STAR stories',
      'Mock interviews'
    ]
  }
];

const DEFAULT_TRACK = {
  label: 'Role preparation',
  topics: [
    'Role fundamentals and vocabulary',
    'Core tooling and workflows',
    'Problem-solving practice',
    'Resume project deep-dive',
    'Behavioral STAR stories',
    'Company and role research',
    'Mock interviews'
  ]
};

function pickTrack(role = '') {
  const haystack = ` ${role.toLowerCase()} `;
  return TRACKS.find((track) => track.keys.some((key) => haystack.includes(key))) || DEFAULT_TRACK;
}

export const studyPlannerTool = {
  name: 'study_planner',
  description:
    'Create a day-by-day interview preparation plan with study topics, practice tasks and milestones. Use when the user asks for a schedule, study plan or preparation roadmap. Persists the checklist for the UI.',
  input_schema: {
    type: 'object',
    properties: {
      days: { type: 'integer', minimum: 1, maximum: 30, description: 'Number of days (default 7).' },
      target_role: { type: 'string', description: 'Role the user is preparing for.' },
      company: { type: 'string', description: 'Optional target company.' }
    },
    required: ['days', 'target_role']
  },
  schema: z.object({
    days: z.number().int().min(1).max(30).default(7),
    target_role: z.string().min(2).max(120),
    company: z.string().max(120).optional()
  }),
  async execute({ days, target_role, company }, ctx) {
    const track = pickTrack(target_role);
    const planId = randomUUID();
    const items = [];

    for (let day = 1; day <= days; day++) {
      let title;
      let tasks;

      if (day === 1) {
        title = 'Resume, story bank and role research';
        tasks = [
          'List your 5 strongest projects and the metric you moved in each.',
          'Write three STAR stories: leadership, conflict and failure.',
          company
            ? `Research ${company}: products, recent news, values and interview rounds.`
            : 'Pick three target companies and note their interview format and values.'
        ];
      } else if (day === days) {
        title = 'Full mock interview and logistics';
        tasks = [
          'Run one 45-minute mock covering technical and behavioral questions.',
          'Review every answer for a quantified result and a clean ending.',
          'Prepare your questions for the interviewer and check your setup.'
        ];
      } else {
        title = track.topics[(day - 2) % track.topics.length];
        tasks = [
          `Study ${title.toLowerCase()} for 60 minutes, then write a 5-line summary.`,
          `Practice one ${title.toLowerCase()} problem or explain it out loud in 3 minutes.`,
          day % 3 === 0
            ? 'Run a 20-minute mock round and note two improvements.'
            : 'Revisit yesterday’s notes and update your story bank.'
        ];
      }

      items.push({
        id: `day-${day}`,
        day,
        title,
        focus: track.label,
        tasks,
        milestone:
          day === days
            ? 'Complete a full mock interview and fix your top two gaps.'
            : `Explain “${title}” clearly with one resume example.`,
        done: false
      });
    }

    const plan = {
      id: planId,
      target_role,
      company: company || null,
      days,
      track: track.label,
      items,
      created_at: new Date().toISOString()
    };

    ctx.db
      .prepare(
        `INSERT INTO study_plans (id, user_id, target_role, company, days, plan)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(planId, ctx.userId, target_role, company || null, days, JSON.stringify(plan));

    return {
      plan_id: planId,
      target_role,
      company: company || null,
      days,
      track: track.label,
      items,
      note: 'The checklist is saved. Progress is persisted through PATCH /api/study-plan/:id/items/:itemId.'
    };
  }
};
