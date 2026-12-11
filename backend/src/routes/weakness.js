import { Router } from 'express';
import { buildTrends } from '../tools/weaknessTrack.js';

function parseIssues(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function createWeaknessRouter({ db, authRequired }) {
  const router = Router();

  router.get('/summary', authRequired, (req, res) => {
    const trends = buildTrends(db, req.user.id, 0);
    const rows = db
      .prepare(
        `SELECT score, word_count, issues, created_at FROM weakness_findings
         WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10`
      )
      .all(req.user.id);

    res.json({
      ...trends,
      latest: rows[0]
        ? {
            score: rows[0].score,
            word_count: rows[0].word_count,
            issues: parseIssues(rows[0].issues),
            created_at: rows[0].created_at
          }
        : null,
      recent: rows.map((row) => ({
        score: row.score,
        word_count: row.word_count,
        issues: parseIssues(row.issues),
        created_at: row.created_at
      }))
    });
  });

  return router;
}
