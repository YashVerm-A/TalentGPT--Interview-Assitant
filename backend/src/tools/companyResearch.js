/**
 * Tool 2 — company_research
 * Curated insider-style profiles for a small set of companies, with a generic
 * structured template for everything else. Keeping this deterministic means
 * the agent can always ground company claims in a known source.
 */
import { z } from 'zod';
import { loadJson } from './_data.js';
import { normalizeKey } from '../utils/text.js';

const companies = loadJson('../data/companies.json');

const aliasIndex = new Map();
for (const [key, profile] of Object.entries(companies)) {
  aliasIndex.set(normalizeKey(key), key);
  aliasIndex.set(normalizeKey(profile.company), key);
  for (const alias of profile.aliases) aliasIndex.set(normalizeKey(alias), key);
}

const GENERIC = {
  overview:
    'No curated profile is available for this company, so treat these as general structured-interview patterns rather than insider knowledge.',
  interview_style:
    'Most structured interviews use a recruiter screen, one or two technical or role-specific rounds, a behavioral/values round, and a hiring-manager conversation. Expect evidence-based follow-ups.',
  rounds: [
    { name: 'Recruiter screen', focus: 'Motivation, fit, timeline and salary expectations' },
    { name: 'Technical / role screen', focus: 'Core skills, problem solving and communication' },
    { name: 'Onsite or panel', focus: 'Deeper technical work, system/design thinking and collaboration' },
    { name: 'Behavioral / values', focus: 'Ownership, conflict, failure and impact using STAR' },
    { name: 'Hiring manager', focus: 'Scope, expectations, growth and team fit' }
  ],
  values: ['Ownership', 'Collaboration', 'Customer focus', 'Clear communication', 'Learning agility'],
  tips: [
    'Research the company’s product, recent announcements and the team you are joining.',
    'Prepare 8 STAR stories with measurable outcomes.',
    'Map your examples to the company’s stated values.',
    'Prepare 3 thoughtful questions about the team’s goals and challenges.',
    'Ask the recruiter which rounds and competencies to expect.'
  ],
  common_questions: [
    'Tell me about yourself and why this role.',
    'Walk me through your most impactful project.',
    'Tell me about a conflict and how you resolved it.',
    'Describe a time you failed and what changed afterwards.',
    'Why this company, and why now?'
  ]
};

/** Resolve a free-text company name to a curated profile (or null). */
export function findCompanyProfile(name) {
  const key = normalizeKey(name);
  if (!key) return { profile: null, requested: name };

  const exact = aliasIndex.get(key);
  if (exact) return { profile: companies[exact], requested: name };

  // Token-subset match: "research google india" -> google india alias.
  const tokens = new Set(key.split(' '));
  let best = null;
  for (const [alias, canonical] of aliasIndex.entries()) {
    if (alias.length < 3) continue;
    const aliasTokens = alias.split(' ');
    if (aliasTokens.every((t) => tokens.has(t))) {
      if (!best || alias.length > best.alias.length) best = { alias, canonical };
    }
  }
  return best ? { profile: companies[best.canonical], requested: name } : { profile: null, requested: name };
}

export const companyResearchTool = {
  name: 'company_research',
  description:
    'Get insider-style intelligence about a target company: interview style, rounds, values, tips and common questions. Use whenever the user asks about a company, its interview process, or how to prepare for a specific employer.',
  input_schema: {
    type: 'object',
    properties: {
      company: {
        type: 'string',
        description: 'Company name, e.g. "Google", "Amazon", "Microsoft", "HAL", "Infosys", "TCS".'
      }
    },
    required: ['company']
  },
  schema: z.object({ company: z.string().min(1).max(120) }),
  async execute({ company }) {
    const { profile } = findCompanyProfile(company);
    if (profile) {
      return {
        source: 'knowledge_base',
        company: profile.company,
        overview: profile.overview,
        interview_style: profile.interview_style,
        rounds: profile.rounds,
        values: profile.values,
        tips: profile.tips,
        common_questions: profile.common_questions
      };
    }
    return {
      source: 'generic',
      company: company.trim(),
      ...GENERIC,
      note: 'Curated profiles exist for Google, Amazon, Microsoft, HAL, Infosys and TCS.'
    };
  }
};
