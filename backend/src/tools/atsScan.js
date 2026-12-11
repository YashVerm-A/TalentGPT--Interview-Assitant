/**
 * Tool 9 — ats_scan
 * Compares the user's resume against a job description: keyword coverage,
 * missing terms, structural/formatting issues and a 0-100 ATS score.
 */
import { z } from 'zod';
import { clamp, countTerm, countWords, extractKeywords, round1 } from '../utils/text.js';

function findSections(text) {
  const lower = text.toLowerCase();
  const definitions = [
    { name: 'experience', re: /\b(experience|work history|employment|professional background)\b/ },
    { name: 'education', re: /\b(education|academic|qualifications|degree)\b/ },
    { name: 'skills', re: /\b(skills|technical skills|competencies|technologies|tech stack)\b/ },
    { name: 'projects', re: /\b(projects|portfolio|selected work)\b/ }
  ];
  return definitions.filter((definition) => definition.re.test(lower)).map((d) => d.name);
}

function countBulletLines(text) {
  return text.split('\n').filter((line) => /^\s*[-•*▪◦]/.test(line)).length;
}

function hasEmail(text) {
  return /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text);
}

function hasPhone(text) {
  return /(?:\+?\d[\d\s().-]{7,}\d)/.test(text);
}

function allCapsRatio(text) {
  const tokens = text.split(/\s+/).filter((token) => /[A-Za-z]/.test(token));
  if (tokens.length === 0) return 0;
  const caps = tokens.filter((token) => token.length >= 3 && token === token.toUpperCase());
  return caps.length / tokens.length;
}

export const atsScanTool = {
  name: 'ats_scan',
  description:
    'Scan the user’s resume against a job description: keyword density, missing terms, formatting issues, an ATS score out of 100 and prioritized fixes. Use when the user provides a job description or asks about ATS optimization.',
  input_schema: {
    type: 'object',
    properties: {
      job_description: {
        type: 'string',
        description: 'The full job description to compare the resume against.'
      }
    },
    required: ['job_description']
  },
  schema: z.object({ job_description: z.string().min(20).max(20_000) }),
  async execute({ job_description }, ctx) {
    const resume = ctx.getResume?.();
    if (!resume?.text) {
      throw new Error('No resume uploaded. Upload a resume before running an ATS scan.');
    }

    const resumeText = resume.text;
    const resumeWords = countWords(resumeText);
    const jdKeywords = extractKeywords(job_description, 30);

    const matched = [];
    const missing = [];
    let totalMatches = 0;
    for (const { term, count: jdCount } of jdKeywords) {
      const resumeCount = countTerm(resumeText, term);
      if (resumeCount > 0) {
        matched.push({ term, resume_count: resumeCount, jd_count: jdCount });
        totalMatches += resumeCount;
      } else {
        missing.push(term);
      }
    }

    const coverage = jdKeywords.length ? matched.length / jdKeywords.length : 0;
    const sectionsFound = findSections(resumeText);
    const email = hasEmail(resumeText);
    const phone = hasPhone(resumeText);
    const bulletLines = countBulletLines(resumeText);
    const dateRanges = /((?:19|20)\d{2})\s*[-–—]\s*((?:19|20)\d{2}|present|current)/i.test(resumeText);
    const pipes = (resumeText.match(/\|/g) || []).length;
    const tabs = (resumeText.match(/\t/g) || []).length;
    const capsRatio = allCapsRatio(resumeText);
    const nonAscii = [...resumeText].filter((char) => char.charCodeAt(0) > 127).length / Math.max(resumeText.length, 1);
    const numberCount = (resumeText.match(/\b\d[\d,.]*\b/g) || []).length;

    const formattingIssues = [];
    if (resumeWords < 250) {
      formattingIssues.push({
        code: 'too_short',
        message: `Resume is only ${resumeWords} words; ATS parsers and recruiters need more evidence.`,
        penalty: 5
      });
    }
    if (resumeWords > 1100) {
      formattingIssues.push({
        code: 'too_long',
        message: `Resume is ${resumeWords} words; trim to 1–2 pages (roughly 400–900 words).`,
        penalty: 3
      });
    }
    if (!dateRanges) {
      formattingIssues.push({
        code: 'no_date_ranges',
        message: 'No clear year ranges found (e.g. “2022–2024”). ATS timelines may fail.',
        penalty: 3
      });
    }
    if (pipes > 8) {
      formattingIssues.push({
        code: 'tables_detected',
        message: 'Many pipe characters suggest tables/columns, which ATS parsers often scramble.',
        penalty: 4
      });
    }
    if (tabs > 5) {
      formattingIssues.push({
        code: 'tab_layout',
        message: 'Tabs suggest a multi-column layout; use a single-column resume for ATS.',
        penalty: 3
      });
    }
    if (capsRatio > 0.18) {
      formattingIssues.push({
        code: 'all_caps',
        message: 'A high proportion of all-caps words can reduce readability and keyword parsing.',
        penalty: 2
      });
    }
    if (nonAscii > 0.02) {
      formattingIssues.push({
        code: 'special_characters',
        message: 'Heavy use of special characters/icons may not parse cleanly.',
        penalty: 2
      });
    }
    if (bulletLines < 4) {
      formattingIssues.push({
        code: 'few_bullets',
        message: 'Few bullet lines found; achievement bullets are easier for ATS and recruiters to scan.',
        penalty: 2
      });
    }
    if (!email || !phone) {
      formattingIssues.push({
        code: 'missing_contact',
        message: `${!email ? 'Email' : ''}${!email && !phone ? ' and ' : ''}${!phone ? 'phone' : ''} not detected in the resume text.`,
        penalty: 2
      });
    }

    const formatScore = clamp(20 - formattingIssues.reduce((sum, issue) => sum + issue.penalty, 0), 0, 20);
    const contactScore = (email ? 5 : 0) + (phone ? 5 : 0);
    const sectionScore = (sectionsFound.length / 4) * 15;
    const keywordScore = coverage * 50;
    const score = clamp(Math.round(keywordScore + sectionScore + contactScore + formatScore), 0, 100);

    const fixes = [];
    if (missing.length) {
      fixes.push({
        priority: 1,
        fix: `Add the most important missing keywords where they are genuinely true: ${missing.slice(0, 8).join(', ')}.`,
        why: 'ATS keyword matching is the largest part of the score.'
      });
    }
    if (numberCount < 3) {
      fixes.push({
        priority: 2,
        fix: 'Add at least three measurable outcomes (%, time saved, revenue, users, latency).',
        why: 'Numbers make achievements credible and recruiter-friendly.'
      });
    }
    const missingSections = ['experience', 'education', 'skills', 'projects'].filter(
      (section) => !sectionsFound.includes(section)
    );
    if (missingSections.length) {
      fixes.push({
        priority: 3,
        fix: `Add clear section headings for: ${missingSections.join(', ')}.`,
        why: 'ATS parsers map content by section headings.'
      });
    }
    if (formattingIssues.length) {
      fixes.push({
        priority: 4,
        fix: formattingIssues[0].message,
        why: 'Formatting problems can hide relevant experience from the parser.'
      });
    }
    if (fixes.length === 0) {
      fixes.push({
        priority: 1,
        fix: 'Keep the current structure and tailor 3–5 keywords for each new job description.',
        why: 'The resume already aligns well with this role.'
      });
    }

    const verdict =
      score >= 80
        ? 'Strong ATS match'
        : score >= 60
          ? 'Promising — close the gaps'
          : score >= 40
            ? 'Needs work'
            : 'High risk of being filtered';

    return {
      score,
      verdict,
      keyword_coverage: round1(coverage * 100),
      keyword_density: round1((totalMatches / Math.max(resumeWords, 1)) * 100),
      matched_keywords: matched.slice(0, 15),
      missing_keywords: missing.slice(0, 15),
      sections_found: sectionsFound,
      formatting_issues: formattingIssues,
      fixes: fixes.slice(0, 6),
      stats: {
        resume_words: resumeWords,
        resume_characters: resumeText.length,
        jd_keywords: jdKeywords.length,
        bullet_lines: bulletLines,
        date_ranges_found: dateRanges,
        email_found: email,
        phone_found: phone
      },
      note: 'Keyword coverage should never come at the cost of honesty. Only add skills you can defend in an interview.'
    };
  }
};
