/**
 * Tool 7 — mock_interview
 * Company- and resume-aware interview questions with follow-ups.
 */
import { z } from 'zod';
import { findCompanyProfile } from './companyResearch.js';
import { truncate } from '../utils/text.js';

const BANK = {
  technical: [
    {
      question: 'Walk me through a technically challenging project and the hardest decision you made.',
      why: 'Tests depth, ownership and trade-off reasoning.',
      follow_up: 'What would you change if you had twice the time?'
    },
    {
      question: 'How would you debug a production endpoint that suddenly returns 500s for 10% of requests?',
      why: 'Tests structured debugging and production awareness.',
      follow_up: 'How would you prevent the same failure next quarter?'
    },
    {
      question: 'Design a rate limiter for a public API.',
      why: 'Tests design thinking, concurrency and edge cases.',
      follow_up: 'How does it behave across multiple regions?'
    },
    {
      question: 'Explain a data structure you used recently and why it was the right fit.',
      why: 'Tests fundamentals and practical judgment.',
      follow_up: 'What are the complexity and memory trade-offs?'
    },
    {
      question: 'How do you ensure code quality when the deadline is tight?',
      why: 'Tests engineering judgment and communication.',
      follow_up: 'Tell me about a time you pushed back on a deadline.'
    }
  ],
  system_design: [
    {
      question: 'Design a URL shortener that handles 100 million links and 10K requests per second.',
      why: 'Tests scalability, storage and API design.',
      follow_up: 'How would you handle hot links and analytics?'
    },
    {
      question: 'Design a notification service for email, SMS and push.',
      why: 'Tests queues, retries and reliability.',
      follow_up: 'How do you prevent duplicate notifications?'
    },
    {
      question: 'How would you design a multi-tenant audit log?',
      why: 'Tests data modeling, isolation and retention.',
      follow_up: 'How would you query it efficiently at scale?'
    },
    {
      question: 'Design a job queue with retries and dead-letter handling.',
      why: 'Tests failure handling and operational thinking.',
      follow_up: 'How do you make processing idempotent?'
    }
  ],
  behavioral: [
    {
      question: 'Tell me about a time you disagreed with a teammate.',
      why: 'Tests conflict resolution and self-awareness.',
      follow_up: 'What did you learn about how you handle disagreement?'
    },
    {
      question: 'Tell me about a time you failed.',
      why: 'Tests accountability and learning.',
      follow_up: 'What specifically changed in your process afterwards?'
    },
    {
      question: 'Describe a time you had to influence without authority.',
      why: 'Tests stakeholder skills and communication.',
      follow_up: 'How did you measure whether the influence worked?'
    },
    {
      question: 'Tell me about a time you took ownership beyond your role.',
      why: 'Tests initiative and ownership.',
      follow_up: 'What was the measurable outcome?'
    },
    {
      question: 'How do you prioritize when everything is urgent?',
      why: 'Tests judgment and communication.',
      follow_up: 'Give me a concrete example with a trade-off.'
    }
  ],
  hr: [
    {
      question: 'Tell me about yourself.',
      why: 'Tests narrative clarity and role fit.',
      follow_up: 'Which part of that background is most relevant here?'
    },
    {
      question: 'Why this company, and why this role?',
      why: 'Tests motivation and research.',
      follow_up: 'What would make you leave in the first year?'
    },
    {
      question: 'Where do you see yourself in three years?',
      why: 'Tests direction and ambition fit.',
      follow_up: 'What skills would you need to get there?'
    },
    {
      question: 'What are your salary expectations?',
      why: 'Tests preparation and negotiation maturity.',
      follow_up: 'How flexible are you on the structure?'
    },
    {
      question: 'Do you have any questions for us?',
      why: 'Tests engagement and judgment.',
      follow_up: 'What would you want to learn in your first 30 days?'
    }
  ],
  phone: [
    {
      question: 'Give me a 60-second overview of your background.',
      why: 'Tests concise positioning.',
      follow_up: 'What is the through-line in your career?'
    },
    {
      question: 'Which project on your resume best demonstrates this role’s skills?',
      why: 'Tests relevance and evidence.',
      follow_up: 'What was your specific contribution?'
    },
    {
      question: 'What are you looking for in your next role?',
      why: 'Tests alignment and clarity.',
      follow_up: 'What would make this role a clear yes?'
    },
    {
      question: 'What is your notice period and timeline?',
      why: 'Tests logistics and professionalism.',
      follow_up: 'Are you interviewing elsewhere?'
    }
  ]
};

function resolveRound(round = '') {
  const value = round.toLowerCase();
  if (value.includes('system') || value.includes('design')) return 'system_design';
  if (value.includes('behav') || value.includes('leadership')) return 'behavioral';
  if (value.includes('hr') || value.includes('culture')) return 'hr';
  if (value.includes('phone') || value.includes('recruiter') || value.includes('screen')) return 'phone';
  if (value.includes('tech') || value.includes('coding') || value.includes('dsa')) return 'technical';
  return 'mixed';
}

const MIXED_ORDER = ['technical', 'behavioral', 'system_design', 'hr', 'technical', 'behavioral', 'phone', 'technical'];

export const mockInterviewTool = {
  name: 'mock_interview',
  description:
    'Generate realistic company-specific mock interview questions with follow-ups, tailored to the user’s resume. Use when the user wants to practice, simulate an interview, or get likely questions.',
  input_schema: {
    type: 'object',
    properties: {
      company: { type: 'string', description: 'Optional target company.' },
      role: { type: 'string', description: 'Optional target role.' },
      round: {
        type: 'string',
        description: 'Optional round: phone, technical, system_design, behavioral, hr or mixed.'
      },
      count: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of questions (default 5).' }
    },
    required: []
  },
  schema: z.object({
    company: z.string().max(120).optional(),
    role: z.string().max(120).optional(),
    round: z.string().max(60).optional(),
    count: z.number().int().min(1).max(10).default(5)
  }),
  async execute({ company = '', role = '', round = 'mixed', count }, ctx) {
    const resolvedRound = resolveRound(round);
    const { profile } = findCompanyProfile(company);
    const query = `${role} ${resolvedRound} projects impact teamwork`.trim();
    const result = await ctx.rag.search(ctx.userId, query, 3);
    const chunks = result.chunks || [];

    const questions = [];
    const seen = new Set();

    if (chunks.length > 0) {
      questions.push({
        question:
          'Pick the project on your resume closest to this role. Walk me through your specific contribution and the measurable result.',
        round: 'resume_deep_dive',
        why: 'Tests ownership and grounds the interview in your real experience.',
        follow_up: 'What would you do differently with hindsight?',
        grounded_in: {
          excerpt: truncate(chunks[0].text, 400),
          score: Math.round((chunks[0].score ?? 0) * 10000) / 10000
        }
      });
      seen.add('resume');
    }

    const roundSequence =
      resolvedRound === 'mixed' ? MIXED_ORDER : Array.from({ length: 10 }, () => resolvedRound);

    // Company-specific questions first for behavioral/HR/mixed rounds.
    if (profile && ['behavioral', 'hr', 'mixed'].includes(resolvedRound)) {
      for (const question of profile.common_questions) {
        if (questions.length >= count) break;
        const key = question.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        questions.push({
          question,
          round: resolvedRound === 'mixed' ? 'behavioral' : resolvedRound,
          why: `Common in ${profile.company} interviews; scored against their values and rubrics.`,
          follow_up: 'Can you give me another example with a different outcome?'
        });
      }
    }

    let cursor = 0;
    while (questions.length < count) {
      const bankRound = roundSequence[cursor % roundSequence.length];
      const bank = BANK[bankRound] || BANK.technical;
      const item = bank[cursor % bank.length];
      cursor += 1;
      const key = item.question.toLowerCase();
      if (seen.has(key)) {
        if (cursor > 80) break;
        continue;
      }
      seen.add(key);
      questions.push({ question: item.question, round: bankRound, why: item.why, follow_up: item.follow_up });
    }

    const prepNotes = profile
      ? [profile.interview_style, ...profile.tips.slice(0, 3)]
      : [
          'Research the company’s product, recent news and the team you are joining.',
          'Prepare 8 STAR stories with measurable outcomes.',
          'Ask the recruiter which rounds and competencies to expect.'
        ];

    return {
      company: profile?.company || company || null,
      company_source: profile ? 'knowledge_base' : company ? 'generic' : 'none',
      role: role || null,
      round: resolvedRound,
      count: questions.length,
      resume_grounded: chunks.length > 0,
      questions: questions.slice(0, count),
      preparation_notes: prepNotes,
      note: chunks.length
        ? undefined
        : 'No resume content was available, so questions are not personalized to your projects.'
    };
  }
};
