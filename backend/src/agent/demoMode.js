/**
 * Demo mode.
 *
 * Runs without an Anthropic key by choosing a sensible tool sequence from the
 * user's message, executing the real tools (real RAG, real SQLite writes) and
 * synthesising a deterministic answer from the results. This is how
 * contributors can try the full UI for free.
 */
import { executeTool } from '../tools/registry.js';
import { findCompanyProfile } from '../tools/companyResearch.js';
import { truncate } from '../utils/text.js';

const SAMPLE_JD = `We are hiring a Software Engineer with 3+ years of experience in Python, JavaScript, React, Node.js, REST APIs, SQL, Docker, AWS, CI/CD, unit testing and system design. Experience with machine learning and data visualization is a plus. Strong communication and problem-solving skills required.`;

const SAMPLE_ANSWER =
  'We worked on a project where we had to improve the website. Basically, we did a lot of things and it was kind of hard. We made some changes and it got better. I think the team was happy with the result.';

const ROLES = [
  { keys: ['frontend', 'front end', 'react'], role: 'frontend engineer' },
  { keys: ['backend', 'back end', 'api'], role: 'backend engineer' },
  { keys: ['full stack', 'fullstack'], role: 'full stack engineer' },
  { keys: ['data scientist', 'data science'], role: 'data scientist' },
  { keys: ['machine learning', 'ml engineer', 'ai engineer'], role: 'machine learning engineer' },
  { keys: ['product manager', 'product owner'], role: 'product manager' },
  { keys: ['devops', 'sre', 'platform engineer'], role: 'devops engineer' },
  { keys: ['qa', 'quality assurance', 'sdet'], role: 'qa engineer' },
  { keys: ['business analyst'], role: 'business analyst' },
  { keys: ['hardware', 'embedded', 'avionics'], role: 'hardware engineer' }
];

const COACHING_TOPICS = [
  { keys: ['nervous', 'anxiety', 'anxious', 'panic', 'scared'], topic: 'nervousness' },
  { keys: ['confidence', 'imposter', 'self doubt', 'shy'], topic: 'confidence' },
  { keys: ['too long', 'too short', 'rambling', 'answer length', 'brief'], topic: 'answer_length' },
  { keys: ['technical explanation', 'whiteboard', 'system design', 'explain technical'], topic: 'technical_explanation' },
  { keys: ['body language', 'posture', 'eye contact'], topic: 'body_language' },
  { keys: ['delivery', 'filler', 'pace', 'voice', 'um'], topic: 'delivery' }
];

function detectRole(text) {
  const lower = text.toLowerCase();
  const found = ROLES.find((entry) => entry.keys.some((key) => lower.includes(key)));
  return found ? found.role : 'software engineer';
}

function detectLevel(text) {
  const lower = text.toLowerCase();
  if (/\b(fresher|entry|graduate|0-2|junior)\b/.test(lower)) return 'fresher';
  if (/\b(senior|lead|staff|principal|5\+)\b/.test(lower)) return 'senior';
  return 'mid';
}

function detectDays(text) {
  const match = text.match(/(\d{1,2})\s*[- ]?days?/i);
  if (match) return Math.min(30, Math.max(1, Number.parseInt(match[1], 10)));
  return 7;
}

function detectCompany(text) {
  return findCompanyProfile(text).profile?.company || '';
}

function detectCoachingTopic(text) {
  const lower = text.toLowerCase();
  const found = COACHING_TOPICS.find((entry) => entry.keys.some((key) => lower.includes(key)));
  return found ? found.topic : 'confidence';
}

function extractJobDescription(message) {
  const marker = message.match(/(?:job description|jd)\s*[:-]\s*([\s\S]+)/i);
  if (marker && marker[1].trim().length > 40) {
    return { text: marker[1].trim(), sample: false };
  }
  return { text: SAMPLE_JD, sample: true };
}

/** Deterministic tool plan used by demo mode (also handy for tests). */
export function planDemoTools(message) {
  const text = String(message || '');
  const lower = text.toLowerCase();
  const plan = [];
  const add = (name, input, extra = {}) => {
    if (plan.length < 3) plan.push({ name, input, ...extra });
  };

  const company = detectCompany(text);

  if (/\b(ats|applicant tracking|job description|jd|keyword|resume scan)\b/.test(lower)) {
    const jd = extractJobDescription(text);
    add('ats_scan', { job_description: jd.text }, { sample: jd.sample });
    return plan;
  }

  if (/\b(salary|compensation|negotiat|ctc|package|lpa|pay)\b/.test(lower)) {
    add('salary_data', {
      role: detectRole(text),
      company: company || undefined,
      experience_level: detectLevel(text)
    });
    return plan;
  }

  if (/\b(study plan|schedule|roadmap|prepare in|day plan|plan for)\b/.test(lower)) {
    add('study_planner', {
      days: detectDays(text),
      target_role: detectRole(text),
      company: company || undefined
    });
    return plan;
  }

  if (/\b(mock|practice interview|simulate|interview questions|ask me)\b/.test(lower)) {
    if (company) add('company_research', { company });
    add('mock_interview', {
      company: company || undefined,
      role: detectRole(text),
      round: lower.includes('behavioral') ? 'behavioral' : 'mixed',
      count: 5
    });
    return plan;
  }

  if (/\b(weakness|feedback|analy[sz]e my answer|filler|too brief|my answer)\b/.test(lower)) {
    const pastedAnswer = text.split(/\n+/).slice(1).join(' ').trim();
    const answer = pastedAnswer.length > 60 ? pastedAnswer : SAMPLE_ANSWER;
    add('weakness_track', { answer_text: answer });
    return plan;
  }

  if (/\b(behavioral|star|leadership|conflict|failure|teamwork|impact)\b/.test(lower)) {
    const type = ['leadership', 'conflict', 'failure', 'teamwork', 'impact'].find((t) => lower.includes(t)) || 'general';
    add('behavioral_bank', { question_type: type });
    if (/\bresume|project|experience\b/.test(lower)) add('rag_retrieval', { query: type, top_k: 3 });
    return plan;
  }

  if (/\b(nervous|confidence|body language|delivery|answer length|technical explanation|filler|eye contact)\b/.test(lower)) {
    add('coaching_tip', { topic: detectCoachingTopic(text) });
    return plan;
  }

  if (company) {
    add('company_research', { company });
    add('rag_retrieval', {
      query: `${detectRole(text)} projects experience impact`,
      top_k: 3
    });
    return plan;
  }

  if (/\b(resume|my experience|my project|my background|my skills|about me|my profile)\b/.test(lower)) {
    add('rag_retrieval', { query: text, top_k: 4 });
    return plan;
  }

  // Default: ground in the resume if possible, then give one coaching tip.
  add('rag_retrieval', { query: text, top_k: 3 });
  add('coaching_tip', { topic: detectCoachingTopic(text) });
  return plan;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bullets(items, prefix = '- ') {
  return items.map((item) => `${prefix}${item}`).join('\n');
}

function renderCompany(result) {
  const rounds = result.rounds
    .slice(0, 5)
    .map((round) => `- **${round.name}** — ${round.focus}`)
    .join('\n');
  return [
    `## ${result.company}: interview style`,
    result.overview,
    `**Interview format**\n${rounds}`,
    `**What they value:** ${result.values.join(', ')}.`,
    `**Preparation tips**\n${bullets(result.tips.slice(0, 3))}`,
    result.source === 'generic' ? '_This is a generic template; no curated profile exists for this company._' : ''
  ]
    .filter(Boolean)
    .join('\n\n');
}

function renderResume(result) {
  if (!result.chunks?.length) {
    return '## From your resume\nNo resume content matched yet. Upload a PDF, DOCX or TXT in the left panel and try again.';
  }
  const snippets = result.chunks
    .slice(0, 2)
    .map((chunk) => `> ${truncate(chunk.text, 260).replace(/\n+/g, ' ')}\n>\n> _Similarity: ${chunk.score}_`)
    .join('\n\n');
  return `## From your resume\n${snippets}`;
}

function renderMock(result) {
  const questions = result.questions
    .map(
      (item, index) =>
        `${index + 1}. **${item.question}**\n   - Why: ${item.why}\n   - Follow-up: ${item.follow_up}`
    )
    .join('\n');
  return `## Mock interview — ${result.company || 'general'}${result.role ? ` · ${result.role}` : ''}\n${questions}`;
}

function renderSalary(result) {
  return [
    `## Salary range — ${result.role} (${result.experience_level})`,
    `**₹${result.range.low}–${result.range.high} LPA** (midpoint ₹${result.range.mid} LPA), indicative ${result.currency}.`,
    `**Opener:** ${result.scripts.opener}`,
    `**Counter:** ${result.scripts.counter}`,
    `_${result.disclaimer}_`
  ].join('\n\n');
}

function renderPlan(result) {
  const days = result.items
    .slice(0, 7)
    .map((item) => `- **Day ${item.day}:** ${item.title} — ${item.milestone}`)
    .join('\n');
  return `## Your ${result.days}-day ${result.target_role} plan\n${days}\n\nThe interactive checklist is in the **Study Plan** tab.`;
}

function renderWeakness(result) {
  const issues = result.current.issues.length
    ? result.current.issues.map((issue) => `- **${issue.code}** — ${issue.message}`).join('\n')
    : '- No major issues detected.';
  return [
    `## Answer score: ${result.current.score}/100`,
    `**Words:** ${result.current.word_count} · **Trend:** ${result.trends.trend} · **Attempts:** ${result.trends.attempts}`,
    `**What to fix**\n${issues}`,
    `**Priority:** ${result.coaching_note}`
  ].join('\n\n');
}

function renderBehavioral(result) {
  const template = result.templates[0];
  return [
    `## STAR template — ${result.question_type}`,
    `**Question:** ${template.question}`,
    template.resume_evidence ? `**Your evidence:** ${truncate(template.resume_evidence.excerpt, 260)}` : '',
    `**Situation:** ${template.star.situation}`,
    `**Task:** ${template.star.task}`,
    `**Action:** ${template.star.action}`,
    `**Result:** ${template.star.result}`
  ]
    .filter(Boolean)
    .join('\n\n');
}

function renderCoaching(result) {
  return [
    `## Coaching — ${result.topic}`,
    result.summary,
    bullets(result.tips.slice(0, 4)),
    `**Exercise:** ${result.exercise}`,
    `**Use this phrase:** “${result.phrase}”`
  ].join('\n\n');
}

function renderAts(result, sample = false) {
  return [
    `## ATS scan: ${result.score}/100 — ${result.verdict}`,
    `**Keyword coverage:** ${result.keyword_coverage}% · **Missing:** ${result.missing_keywords.slice(0, 8).join(', ') || 'none'}`,
    `**Top fixes**\n${result.fixes.map((fix) => `- ${fix.fix}`).join('\n')}`,
    sample
      ? '_Demo mode used a sample job description because none was provided._'
      : '_Demo mode ran a real ATS scan against the job description you supplied._'
  ].join('\n\n');
}

function renderToolResult(name, result, entry = {}) {
  switch (name) {
    case 'company_research':
      return renderCompany(result);
    case 'rag_retrieval':
      return renderResume(result);
    case 'mock_interview':
      return renderMock(result);
    case 'salary_data':
      return renderSalary(result);
    case 'study_planner':
      return renderPlan(result);
    case 'weakness_track':
      return renderWeakness(result);
    case 'behavioral_bank':
      return renderBehavioral(result);
    case 'coaching_tip':
      return renderCoaching(result);
    case 'ats_scan':
      return renderAts(result, entry.sample);
    default:
      return `## ${name}\n${truncate(JSON.stringify(result), 800)}`;
  }
}

export function synthesizeDemoAnswer(message, results) {
  return synthesize(message, results);
}

function synthesize(message, results) {
  if (results.length === 0) {
    return `Hi! I'm TalentGPT. I can research a company, run a mock interview, scan your resume for ATS, build a study plan, analyse an answer, or help with salary negotiation.\n\nUpload your resume and try one of the quick actions below — or ask me something like **“Research Google for me and tell me their interview style.”**`;
  }
  const sections = results.map((entry) =>
    entry.is_error
      ? `## ${entry.name}\nThe tool could not complete: ${entry.result.error}`
      : renderToolResult(entry.name, entry.result, entry)
  );
  sections.unshift(
    `> **Demo mode** — no live provider key required. The tools below ran for real; the final answer is composed deterministically from their output.`
  );
  const nextStep = results.some((entry) => entry.name === 'study_planner')
    ? 'Open the **Study Plan** tab and check off Day 1.'
    : results.some((entry) => entry.name === 'company_research')
      ? 'Want to practise? Ask me for a **mock interview** for this company.'
      : 'Upload your resume if you have not yet, then ask a follow-up for a more personalised answer.';
  sections.push(`## Next step\n${nextStep}`);
  return sections.join('\n\n');
}

export async function runDemoAgent({ message, ctx, emit = () => {}, delayMs = 12 }) {
  const plan = planDemoTools(message);
  const results = [];
  const trace = [];

  if (plan.length > 0) {
    emit('iteration', { iteration: 1, max: 1, demo: true });
  }

  for (const step of plan) {
    const started = Date.now();
    emit('tool_call_start', {
      id: `demo-${step.name}-${trace.length + 1}`,
      name: step.name,
      input: step.input,
      iteration: 1
    });
    let result;
    let isError = false;
    try {
      result = await executeTool(step.name, step.input, ctx);
    } catch (error) {
      isError = true;
      result = { error: error.message };
    }
    const latency_ms = Math.max(1, Date.now() - started);
    emit('tool_call_result', {
      id: `demo-${step.name}-${trace.length + 1}`,
      name: step.name,
      result,
      is_error: isError,
      latency_ms,
      iteration: 1
    });
    results.push({ name: step.name, result, is_error: isError, sample: step.sample });
    trace.push({ name: step.name, latency_ms, is_error: isError });
    if (delayMs > 0) await sleep(delayMs);
  }

  const text = synthesize(message, results);

  // Simulate streaming so the UI behaves exactly like the real agent.
  const words = text.split(/(\s+)/);
  for (let i = 0; i < words.length; i += 8) {
    emit('assistant_delta', { text: words.slice(i, i + 8).join(''), iteration: plan.length ? 1 : 0 });
    if (delayMs > 0) await sleep(Math.max(1, Math.floor(delayMs / 2)));
  }

  emit('final', {
    text,
    iterations: plan.length ? 1 : 0,
    usage: null,
    tool_calls: trace.length,
    demo: true
  });

  return { text, iterations: plan.length ? 1 : 0, usage: null, trace, demo: true };
}
