/**
 * Tool 6 — weakness_track
 * Heuristic analysis of a spoken/written interview answer. Findings are stored
 * per user so the dashboard can show patterns across sessions.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { clamp, countTerm } from '../utils/text.js';

const FILLERS = ['um', 'uh', 'er', 'ah', 'like', 'basically', 'actually', 'literally', 'you know', 'sort of', 'kind of', 'i mean', 'right'];
const RESULT_CUES = ['result', 'improved', 'increased', 'reduced', 'delivered', 'achieved', 'launched', 'impact', 'saved', 'grew', 'cut', 'accelerated', 'revenue', 'conversion', 'latency', 'cost'];
const STRUCTURE_CUES = ['situation', 'task', 'action', 'result', 'because', 'so that', 'which led', 'first', 'then'];

export function analyzeAnswer(answerText) {
  const text = String(answerText || '').trim();
  const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const lower = text.toLowerCase();

  const fillerCounts = {};
  let fillerTotal = 0;
  for (const filler of FILLERS) {
    const count = countTerm(lower, filler);
    if (count > 0) {
      fillerCounts[filler] = count;
      fillerTotal += count;
    }
  }

  const numbers = text.match(/\b\d[\d,.]*\b/g) || [];
  const metricsCount = numbers.length;
  const iCount = (text.match(/\bI\b/g) || []).length;
  const weCount = (lower.match(/\b(?:we|our|us)\b/g) || []).length;
  const resultCues = RESULT_CUES.filter((cue) => lower.includes(cue)).length;
  const structureCues = STRUCTURE_CUES.filter((cue) => lower.includes(cue)).length;

  const issues = [];
  let score = 100;

  if (wordCount < 40) {
    score -= 25;
    issues.push({
      code: 'too_brief',
      severity: 'high',
      message: `Answer is only ${wordCount} words; interviewers cannot assess your reasoning.`,
      tip: 'Expand to 60–120 words: context, your specific action, and the result.'
    });
  } else if (wordCount > 260) {
    score -= 10;
    issues.push({
      code: 'rambling',
      severity: 'medium',
      message: `Answer is ${wordCount} words, which is long for a spoken response.`,
      tip: 'Lead with the headline, keep one example, and stop after the result.'
    });
  }

  if (metricsCount === 0) {
    score -= 20;
    issues.push({
      code: 'no_metrics',
      severity: 'high',
      message: 'No numbers or measurable outcomes were detected.',
      tip: 'Add at least one metric: %, time saved, revenue, users, latency or cost.'
    });
  }

  if (weCount > iCount) {
    score -= 15;
    issues.push({
      code: 'we_not_i',
      severity: 'medium',
      message: `Uses “we/our” (${weCount}) more than “I” (${iCount}); your contribution is unclear.`,
      tip: 'Keep the team context, but start action sentences with “I”.'
    });
  }

  if (fillerTotal >= 3) {
    score -= 10;
    issues.push({
      code: 'filler_overuse',
      severity: 'medium',
      message: `Detected ${fillerTotal} filler word(s): ${Object.keys(fillerCounts).join(', ')}.`,
      tip: 'Replace fillers with a short pause and a signpost such as “First…”.'
    });
  }

  if (resultCues === 0) {
    score -= 10;
    issues.push({
      code: 'no_result',
      severity: 'medium',
      message: 'No clear result or impact language was detected.',
      tip: 'Finish with what changed: “As a result, …”.'
    });
  }

  if (structureCues === 0 && wordCount >= 40) {
    score -= 10;
    issues.push({
      code: 'no_structure',
      severity: 'low',
      message: 'The answer lacks obvious structure signposts.',
      tip: 'Use STAR or “First / Then / As a result” to make it easy to follow.'
    });
  }

  const strengths = [];
  if (metricsCount > 0) strengths.push('Includes quantified evidence.');
  if (iCount >= weCount && iCount > 0) strengths.push('Uses clear ownership language.');
  if (wordCount >= 40 && wordCount <= 260) strengths.push('Answer length is in a healthy range.');
  if (fillerTotal === 0) strengths.push('No filler words detected.');

  return {
    word_count: wordCount,
    score: clamp(Math.round(score), 0, 100),
    issues,
    strengths,
    signals: {
      metrics: metricsCount,
      i_count: iCount,
      we_count: weCount,
      filler_total: fillerTotal,
      filler_counts: fillerCounts,
      result_cues: resultCues
    }
  };
}

export function buildTrends(db, userId, currentScore = 0) {
  const rows = db
    .prepare(
      `SELECT issues, score, created_at FROM weakness_findings
       WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20`
    )
    .all(userId);

  const counts = new Map();
  for (const row of rows) {
    let issues;
    try {
      issues = JSON.parse(row.issues);
    } catch {
      issues = [];
    }
    for (const issue of issues) {
      const existing = counts.get(issue.code) || { code: issue.code, message: issue.message, count: 0 };
      existing.count += 1;
      counts.set(issue.code, existing);
    }
  }

  const chronological = [...rows].reverse();
  const scores = chronological.map((row) => row.score);
  let trend = 'stable';
  if (scores.length >= 4) {
    const half = Math.floor(scores.length / 2);
    const older = scores.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const newer = scores.slice(half).reduce((a, b) => a + b, 0) / (scores.length - half);
    if (newer - older >= 5) trend = 'improving';
    else if (older - newer >= 5) trend = 'declining';
  }

  return {
    attempts: rows.length,
    average_score: rows.length ? Math.round(rows.reduce((a, b) => a + b.score, 0) / rows.length) : currentScore,
    best_score: rows.length ? Math.max(...rows.map((r) => r.score)) : currentScore,
    trend,
    recurring_issues: [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 6),
    recent_scores: chronological.slice(-10).map((row) => ({ score: row.score, at: row.created_at }))
  };
}

export const weaknessTrackTool = {
  name: 'weakness_track',
  description:
    'Analyze an interview answer for brevity, missing metrics, “we vs I” ownership, filler words and missing results. Stores findings per user and returns cross-session trends.',
  input_schema: {
    type: 'object',
    properties: {
      answer_text: { type: 'string', description: 'The answer to analyze (transcript or written answer).' }
    },
    required: ['answer_text']
  },
  schema: z.object({ answer_text: z.string().min(10).max(20_000) }),
  async execute({ answer_text }, ctx) {
    const analysis = analyzeAnswer(answer_text);
    const id = randomUUID();

    ctx.db
      .prepare(
        `INSERT INTO weakness_findings (id, user_id, answer_text, issues, word_count, score)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, ctx.userId, answer_text, JSON.stringify(analysis.issues), analysis.word_count, analysis.score);

    const trends = buildTrends(ctx.db, ctx.userId, analysis.score);

    return {
      current: {
        word_count: analysis.word_count,
        score: analysis.score,
        issues: analysis.issues,
        strengths: analysis.strengths,
        signals: analysis.signals
      },
      trends,
      coaching_note:
        analysis.issues.length === 0
          ? 'Strong answer. Keep the same structure and quantify the result every time.'
          : `Priority fix: ${analysis.issues[0].tip}`
    };
  }
};
