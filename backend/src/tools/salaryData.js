/**
 * Tool 3 — salary_data
 * Indicative Indian salary bands (INR LPA) plus three negotiation scripts.
 * Values are curated and clearly labelled as indicative, not live market data.
 */
import { z } from 'zod';
import { loadJson } from './_data.js';
import { normalizeKey, round1 } from '../utils/text.js';

const data = loadJson('../data/salaries.json');

const roleIndex = new Map();
for (const [key, role] of Object.entries(data.roles)) {
  roleIndex.set(normalizeKey(key), key);
  for (const alias of role.aliases) roleIndex.set(normalizeKey(alias), key);
}

const LEVEL_ALIASES = {
  fresher: ['fresher', 'entry', 'graduate', 'intern', '0-2', '0 to 2', 'junior'],
  mid: ['mid', 'intermediate', '2-5', '2 to 5', '3 years', '4 years', 'associate'],
  senior: ['senior', 'lead', 'staff', '5+', '5 to 10', 'experienced', 'principal']
};

function resolveRole(role) {
  const key = normalizeKey(role);
  if (roleIndex.has(key)) return { canonical: roleIndex.get(key), matched: true };

  const tokens = new Set(key.split(' '));
  for (const [alias, canonical] of roleIndex.entries()) {
    const aliasTokens = alias.split(' ');
    if (aliasTokens.length >= 1 && aliasTokens.every((t) => tokens.has(t))) {
      return { canonical, matched: true };
    }
  }
  return { canonical: 'software engineer', matched: false };
}

function resolveLevel(level) {
  const key = normalizeKey(level || '');
  if (!key) return 'mid';
  for (const [canonical, aliases] of Object.entries(LEVEL_ALIASES)) {
    if (aliases.some((alias) => key === alias || key.includes(alias))) return canonical;
  }
  return 'mid';
}

function resolveTier(company) {
  const key = normalizeKey(company || '');
  if (!key) return 'generic';
  for (const [tier, names] of Object.entries(data.company_tiers)) {
    if (names.some((name) => key === name || key.split(' ').includes(name))) return tier;
  }
  return 'generic';
}

export const salaryDataTool = {
  name: 'salary_data',
  description:
    'Get indicative Indian salary ranges (INR LPA) for a role and experience level, plus three negotiation scripts (opener, counter, anchor). Use for compensation questions or negotiation prep.',
  input_schema: {
    type: 'object',
    properties: {
      role: { type: 'string', description: 'Job title, e.g. "software engineer", "data scientist".' },
      company: { type: 'string', description: 'Optional target company, used to adjust for company tier.' },
      experience_level: {
        type: 'string',
        description: 'Optional level: fresher, mid or senior.'
      }
    },
    required: ['role']
  },
  schema: z.object({
    role: z.string().min(2).max(120),
    company: z.string().max(120).optional(),
    experience_level: z.string().max(60).optional()
  }),
  async execute({ role, company, experience_level }) {
    const resolved = resolveRole(role);
    const roleData = data.roles[resolved.canonical];
    const level = resolveLevel(experience_level);
    const tier = resolveTier(company);
    const multiplier = data.tier_multiplier[tier] ?? 1;
    const [low, mid, high] = roleData.levels[level].map((v) => round1(v * multiplier));
    const companyLabel = company?.trim() || 'the company';

    const scripts = {
      opener: `Based on my research and the scope of the ${resolved.canonical} role at ${companyLabel}, I'm targeting a package in the ${mid}–${high} LPA range for this level. Is that aligned with your band?`,
      counter: `I appreciate the offer. Given the market range of ${low}–${high} LPA and the impact I can own in the first year, could we move the base closer to ${round1((mid + high) / 2)} LPA? I'm flexible on how the rest is structured.`,
      anchor: `I'd like to anchor the conversation around ${high} LPA, which reflects the scope and outcomes we discussed. What flexibility do you have on base and variable pay?`
    };

    return {
      role: resolved.canonical,
      requested_role: role,
      role_matched: resolved.matched,
      company: company?.trim() || null,
      company_tier: tier,
      experience_level: level,
      currency: data.currency,
      unit: data.unit,
      range: { low, mid, high },
      scripts,
      notes: roleData.notes,
      disclaimer: data.disclaimer
    };
  }
};
