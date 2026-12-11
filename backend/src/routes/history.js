import { Router } from 'express';

export function createHistoryRouter({ db, authRequired }) {
  const router = Router();

  router.get('/', authRequired, (req, res) => {
    const rows = db
      .prepare(
        `SELECT id, role, content, meta, created_at FROM chat_messages
         WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100`
      )
      .all(req.user.id)
      .reverse();

    res.json({
      messages: rows.map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        meta: row.meta ? JSON.parse(row.meta) : null,
        created_at: row.created_at
      }))
    });
  });

  router.delete('/', authRequired, (req, res) => {
    const result = db.prepare('DELETE FROM chat_messages WHERE user_id = ?').run(req.user.id);
    res.json({ deleted: result.changes });
  });

  return router;
}
