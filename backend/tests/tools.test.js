import test from 'node:test';
import assert from 'node:assert/strict';
import { executeTool, toolSchemas, tools } from '../src/tools/registry.js';
import { createTestEnv, ingestSample, readFixture } from './helpers.js';

test('registry exposes exactly nine valid tools', () => {
  const names = tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'ats_scan',
    'behavioral_bank',
    'coaching_tip',
    'company_research',
    'mock_interview',
    'rag_retrieval',
    'salary_data',
    'study_planner',
    'weakness_track'
  ]);
  assert.equal(toolSchemas.length, 9);
  for (const schema of toolSchemas) {
    assert.equal(schema.input_schema.type, 'object');
    assert.ok(schema.description.length > 30);
  }
});

test('executeTool rejects unknown tools and invalid arguments', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  await assert.rejects(() => executeTool('nope', {}, env.ctx), /Unknown tool/);
  await assert.rejects(
    () => executeTool('rag_retrieval', { top_k: 2 }, env.ctx),
    /Invalid arguments for rag_retrieval/
  );
});

test('rag_retrieval returns relevant resume chunks', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const result = await executeTool(
    'rag_retrieval',
    { query: 'Python API latency Redis', top_k: 3 },
    env.ctx
  );
  assert.ok(result.chunks.length >= 1);
  assert.equal(result.backend, 'js-tfidf');
  assert.match(result.chunks[0].text, /Python|latency|Redis/i);
});

test('company_research returns curated and generic profiles', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const google = await executeTool('company_research', { company: 'Google' }, env.ctx);
  assert.equal(google.source, 'knowledge_base');
  assert.equal(google.company, 'Google');
  assert.ok(google.rounds.length >= 3);
  assert.ok(google.tips.length >= 3);

  const unknown = await executeTool('company_research', { company: 'Nebula Systems' }, env.ctx);
  assert.equal(unknown.source, 'generic');
  assert.equal(unknown.company, 'Nebula Systems');
  assert.ok(unknown.common_questions.length >= 3);
});

test('salary_data returns bands and three negotiation scripts', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const result = await executeTool(
    'salary_data',
    { role: 'data scientist', company: 'Google', experience_level: 'senior' },
    env.ctx
  );
  assert.equal(result.currency, 'INR');
  assert.equal(result.experience_level, 'senior');
  assert.ok(result.range.high > result.range.low);
  assert.ok(result.scripts.opener && result.scripts.counter && result.scripts.anchor);

  const fallback = await executeTool('salary_data', { role: 'space chef' }, env.ctx);
  assert.equal(fallback.role_matched, false);
  assert.ok(fallback.range.mid > 0);
});

test('behavioral_bank grounds STAR templates in resume evidence', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const result = await executeTool(
    'behavioral_bank',
    { question_type: 'leadership', focus: 'migration' },
    env.ctx
  );
  assert.equal(result.resume_grounded, true);
  assert.ok(result.templates.length >= 1);
  assert.ok(result.templates[0].resume_evidence.excerpt.length > 20);
  assert.match(result.templates[0].star.action, /personally|I/);

  const empty = createTestEnv();
  t.after(empty.cleanup);
  const generic = await executeTool('behavioral_bank', { question_type: 'failure' }, empty.ctx);
  assert.equal(generic.resume_grounded, false);
  assert.equal(generic.templates[0].resume_evidence, null);
});

test('study_planner persists a day-by-day checklist', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const result = await executeTool(
    'study_planner',
    { days: 5, target_role: 'backend engineer', company: 'Amazon' },
    env.ctx
  );
  assert.equal(result.days, 5);
  assert.equal(result.items.length, 5);
  assert.equal(result.items[0].done, false);
  assert.ok(result.items[4].title.toLowerCase().includes('mock'));

  const row = env.db
    .prepare('SELECT plan FROM study_plans WHERE id = ? AND user_id = ?')
    .get(result.plan_id, env.user.id);
  assert.ok(row);
  assert.equal(JSON.parse(row.plan).items.length, 5);
});

test('weakness_track analyzes answers and stores cross-session trends', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const weak = await executeTool(
    'weakness_track',
    {
      answer_text:
        'We worked on a project. Basically we did a lot of things and it was kind of hard. We made changes and it got better.'
    },
    env.ctx
  );
  assert.ok(weak.current.score < 100);
  assert.ok(weak.current.issues.some((issue) => issue.code === 'no_metrics'));
  assert.ok(weak.current.issues.some((issue) => issue.code === 'we_not_i'));

  const strong = await executeTool(
    'weakness_track',
    {
      answer_text:
        'I led the migration of our billing API to FastAPI. First I mapped the dependencies, then I split the work into three services. As a result, p95 latency dropped by 38 percent and incidents fell by 25 percent.'
    },
    env.ctx
  );
  assert.ok(strong.current.score > weak.current.score);
  assert.equal(strong.trends.attempts, 2);

  const count = env.db
    .prepare('SELECT COUNT(*) AS c FROM weakness_findings WHERE user_id = ?')
    .get(env.user.id);
  assert.equal(count.c, 2);
});

test('mock_interview generates company and resume aware questions', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const result = await executeTool(
    'mock_interview',
    { company: 'Google', role: 'backend engineer', round: 'mixed', count: 5 },
    env.ctx
  );
  assert.equal(result.company, 'Google');
  assert.equal(result.company_source, 'knowledge_base');
  assert.equal(result.questions.length, 5);
  assert.equal(result.resume_grounded, true);
  assert.ok(result.questions.some((question) => question.round === 'resume_deep_dive'));
  assert.ok(result.questions.every((question) => question.follow_up));
});

test('coaching_tip returns categorized advice and a fallback', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  const nervous = await executeTool('coaching_tip', { topic: 'nervousness' }, env.ctx);
  assert.equal(nervous.source, 'knowledge_base');
  assert.equal(nervous.topic, 'Nervousness');
  assert.ok(nervous.tips.length >= 4);

  const unknown = await executeTool('coaching_tip', { topic: 'quantum charisma' }, env.ctx);
  assert.equal(unknown.source, 'general');
  assert.ok(unknown.available_topics.includes('Confidence'));
});

test('ats_scan scores a resume against a job description', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);
  await ingestSample(env);

  const result = await executeTool(
    'ats_scan',
    { job_description: readFixture('sample-jd.txt') },
    env.ctx
  );
  assert.ok(result.score >= 0 && result.score <= 100);
  assert.ok(result.keyword_coverage > 0);
  assert.ok(result.matched_keywords.length > 0);
  assert.ok(result.fixes.length > 0);
  assert.ok(result.stats.resume_words > 100);
});

test('ats_scan errors cleanly when no resume exists', async (t) => {
  const env = createTestEnv();
  t.after(env.cleanup);

  await assert.rejects(
    () => executeTool('ats_scan', { job_description: readFixture('sample-jd.txt') }, env.ctx),
    /No resume uploaded/
  );
});
