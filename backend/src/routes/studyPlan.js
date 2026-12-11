import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/errors.js';
import { validate } from '../utils/validate.js';

const patchSchema = z.object({ done: z.boolean() });

function getPlan(db, userId, planId) {
  const row = db
    .prepare('SELECT id, plan FROM study_plans WHERE id = ? AND user_id = ?')
    .get(planId, userId);
  if (!row) throw new AppError(404, 'Study plan not found.');
  return { row, plan: JSON.parse(row.plan) };
}

export function createStudyPlanRouter({ db, authRequired }) {
  const router = Router();

  router.get('/latest', authRequired, (req, res) => {
    const row = db
      .prepare(
        'SELECT id, plan FROM study_plans WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
      )
      .get(req.user.id);
    if (!row) return res.json({ plan: null });
    return res.json({ plan: JSON.parse(row.plan) });
  });

  router.get('/:id', authRequired, (req, res) => {
    const { plan } = getPlan(db, req.user.id, req.params.id);
    res.json({ plan });
  });

  router.patch('/:id/items/:itemId', authRequired, (req, res) => {
    const { done } = validate(patchSchema, req.body);
    const { row, plan } = getPlan(db, req.user.id, req.params.id);
    const item = plan.items?.find((entry) => entry.id === req.params.itemId);
    if (!item) throw new AppError(404, 'Study plan item not found.');

    item.done = done;
    plan.updated_at = new Date().toISOString();
    db.prepare('UPDATE study_plans SET plan = ? WHERE id = ? AND user_id = ?').run(
      JSON.stringify(plan),
      row.id,
      req.user.id
    );
    res.json({ plan });
  });

  return router;
}
