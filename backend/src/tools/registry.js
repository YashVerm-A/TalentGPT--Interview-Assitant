/**
 * Tool registry — the single source of truth for the nine tools.
 *
 * `toolSchemas` is provider-neutral (Anthropic-style input_schema) and every
 * LLM adapter converts it. `executeTool` throws on invalid input, while
 * `executeToolRepairing` is the agent-facing path: it unwraps common model
 * mistakes, coerces scalar types, and returns a graceful `is_error` result
 * instead of crashing the stream.
 */
import { ragRetrievalTool } from './ragRetrieval.js';
import { companyResearchTool } from './companyResearch.js';
import { salaryDataTool } from './salaryData.js';
import { behavioralBankTool } from './behavioralBank.js';
import { studyPlannerTool } from './studyPlanner.js';
import { weaknessTrackTool } from './weaknessTrack.js';
import { mockInterviewTool } from './mockInterview.js';
import { coachingTipTool } from './coachingTip.js';
import { atsScanTool } from './atsScan.js';

export const tools = [
  ragRetrievalTool,
  companyResearchTool,
  salaryDataTool,
  behavioralBankTool,
  studyPlannerTool,
  weaknessTrackTool,
  mockInterviewTool,
  coachingTipTool,
  atsScanTool
];

export const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));

/** Tools without side effects whose output only depends on user + arguments. */
const CACHEABLE_TOOLS = new Set([
  'rag_retrieval',
  'company_research',
  'salary_data',
  'behavioral_bank',
  'mock_interview',
  'coaching_tip',
  'ats_scan'
]);

export function isCacheableTool(name) {
  return CACHEABLE_TOOLS.has(name);
}

/** Anthropic-style schemas; adapters convert them per provider. */
export const toolSchemas = tools.map((tool) => ({
  name: tool.name,
  description: tool.description,
  input_schema: tool.input_schema
}));

const INPUT_ALIASES = {
  rag_retrieval: { q: 'query', search: 'query', search_query: 'query', query_text: 'query', topK: 'top_k', limit: 'top_k' },
  company_research: { company_name: 'company', name: 'company', employer: 'company' },
  salary_data: {
    role_name: 'role',
    title: 'role',
    company_name: 'company',
    level: 'experience_level',
    seniority: 'experience_level'
  },
  behavioral_bank: { type: 'question_type', category: 'question_type', topic: 'focus' },
  study_planner: { role: 'target_role', target: 'target_role', targetRole: 'target_role', num_days: 'days', duration_days: 'days' },
  weakness_track: { answer: 'answer_text', text: 'answer_text', response: 'answer_text' },
  mock_interview: { company_name: 'company', role_name: 'role', interview_type: 'round', num_questions: 'count' },
  coaching_tip: { topic_name: 'topic', subject: 'topic' },
  ats_scan: { jd: 'job_description', jobDescription: 'job_description', text: 'job_description', description: 'job_description' }
};

export class ToolInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolInputError';
  }
}

function safeParse(tool, input) {
  return tool.schema.safeParse(input ?? {});
}

function issueDetails(parsed) {
  return parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    .join('; ');
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || !['{', '['].includes(trimmed[0])) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function coerceValue(value, expected) {
  if (value === undefined || value === null) return value;
  if (expected === 'string') {
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object') return JSON.stringify(value);
  }
  if (expected === 'number') {
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  if (expected === 'integer') {
    if (typeof value === 'string' && Number.isFinite(Number(value))) return Math.trunc(Number(value));
    if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  }
  if (expected === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  if (expected === 'array') {
    if (!Array.isArray(value)) {
      const parsed = parseMaybeJson(value);
      return Array.isArray(parsed) ? parsed : [parsed];
    }
  }
  return value;
}

/**
 * Best-effort repair of weak-model arguments. This is deliberately
 * conservative: it only fixes shapes a model commonly gets wrong, never
 * invents required values.
 */
export function repairToolInput(name, rawInput) {
  const tool = toolsByName.get(name);
  if (!tool) return rawInput;
  let candidate = parseMaybeJson(rawInput ?? {});
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
  candidate = { ...candidate };

  // Unwrap {"arguments": {...}} / {"input": {...}} envelopes.
  for (const key of ['arguments', 'input', 'parameters', 'args']) {
    if (
      candidate[key] &&
      typeof candidate[key] === 'object' &&
      !Array.isArray(candidate[key]) &&
      Object.keys(candidate).length <= 2
    ) {
      candidate = { ...candidate, ...candidate[key] };
      delete candidate[key];
    }
  }

  // Apply common field aliases when the canonical field is absent.
  const aliases = INPUT_ALIASES[name] || {};
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (candidate[alias] !== undefined && candidate[canonical] === undefined) {
      candidate[canonical] = candidate[alias];
    }
  }

  let parsed = safeParse(tool, candidate);
  for (let pass = 0; pass < 3 && !parsed.success; pass += 1) {
    let changed = false;
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (typeof field !== 'string') continue;
      const expected = issue.expected;
      const next = coerceValue(candidate[field], expected);
      if (next !== candidate[field]) {
        candidate[field] = next;
        changed = true;
      }
      if (issue.code === 'too_small' && typeof candidate[field] === 'number') {
        const minimum = issue.minimum ?? issue.inclusive;
        if (typeof minimum === 'number' && candidate[field] < minimum) {
          candidate[field] = minimum;
          changed = true;
        }
      }
      if (issue.code === 'too_big' && typeof candidate[field] === 'number') {
        const maximum = issue.maximum ?? issue.inclusive;
        if (typeof maximum === 'number' && candidate[field] > maximum) {
          candidate[field] = maximum;
          changed = true;
        }
      }
    }
    if (!changed) break;
    parsed = safeParse(tool, candidate);
  }

  return candidate;
}

export function prepareToolCall(name, input) {
  const tool = toolsByName.get(name);
  if (!tool) {
    return {
      ok: false,
      code: 'TOOL_UNAVAILABLE',
      error: `Tool unavailable: ${name}. Continue without it and tell the user that part could not run.`
    };
  }

  let parsed = safeParse(tool, input);
  let repaired = false;
  let candidate = input;
  if (!parsed.success) {
    const repairedInput = repairToolInput(name, input);
    parsed = safeParse(tool, repairedInput);
    if (parsed.success && JSON.stringify(repairedInput) !== JSON.stringify(input)) {
      repaired = true;
      candidate = repairedInput;
    }
  }

  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_TOOL_ARGUMENTS',
      error: `Invalid arguments for ${name}: ${issueDetails(parsed)}. Re-issue the tool call with valid arguments or continue without it.`,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'input',
        message: issue.message
      }))
    };
  }

  return { ok: true, tool, input: parsed.data, repaired, candidate };
}

export async function executeTool(name, input, ctx) {
  if (!toolsByName.has(name)) throw new ToolInputError(`Unknown tool: ${name}`);
  const prepared = prepareToolCall(name, input);
  if (!prepared.ok) throw new ToolInputError(prepared.error);
  return prepared.tool.execute(prepared.input, ctx);
}

/**
 * Agent-facing execution: never throws for unknown tools or invalid input.
 * Tool implementation failures are also converted into a clean result.
 */
export async function executeToolRepairing(name, input, ctx) {
  const prepared = prepareToolCall(name, input);
  if (!prepared.ok) return prepared;
  try {
    const result = await prepared.tool.execute(prepared.input, ctx);
    return { ok: true, result, input: prepared.input, repaired: prepared.repaired };
  } catch (error) {
    return {
      ok: false,
      code: 'TOOL_ERROR',
      error: error.message || `Tool ${name} failed.`
    };
  }
}
