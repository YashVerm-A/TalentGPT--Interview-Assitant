import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { AppError } from '../utils/errors.js';
import { extractResumeText } from '../services/resumeParser.js';

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt']);
const ALLOWED_MIME = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'application/octet-stream'
]);

function buildUploader(config) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
    fileFilter(req, file, callback) {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME.has(file.mimetype)) {
        return callback(
          new AppError(415, 'Unsupported file type. Upload a PDF, DOCX or TXT resume.')
        );
      }
      return callback(null, true);
    }
  });
}

export function createResumeRouter({ db, rag, config, authRequired, logger }) {
  const router = Router();
  const upload = buildUploader(config);

  router.post('/upload', authRequired, upload.single('resume'), async (req, res) => {
    if (!req.file) throw new AppError(400, 'Attach a resume file in the "resume" field.');

    const text = await extractResumeText(req.file);
    let ingestion;
    try {
      ingestion = await rag.ingest(req.user.id, text);
    } catch (error) {
      logger.error('Resume ingestion failed', { requestId: req.id, error: error.message });
      throw new AppError(502, 'Resume parsed but indexing failed. Please try again.');
    }

    db.prepare(
      `INSERT INTO resumes (user_id, filename, mime_type, text, chunk_count, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         filename = excluded.filename,
         mime_type = excluded.mime_type,
         text = excluded.text,
         chunk_count = excluded.chunk_count,
         updated_at = datetime('now')`
    ).run(req.user.id, req.file.originalname, req.file.mimetype, text, ingestion.chunks);

    logger.info('Resume ingested', {
      requestId: req.id,
      userId: req.user.id,
      chunks: ingestion.chunks,
      backend: ingestion.backend
    });

    res.json({
      message: 'Resume uploaded and indexed.',
      resume: {
        filename: req.file.originalname,
        mime_type: req.file.mimetype,
        chunk_count: ingestion.chunks,
        backend: ingestion.backend
      }
    });
  });

  router.get('/', authRequired, (req, res) => {
    const row = db.prepare('SELECT * FROM resumes WHERE user_id = ?').get(req.user.id);
    if (!row) return res.json({ resume: null });
    return res.json({
      resume: {
        filename: row.filename,
        mime_type: row.mime_type,
        chunk_count: row.chunk_count,
        preview: row.text.slice(0, 280),
        created_at: row.created_at,
        updated_at: row.updated_at
      }
    });
  });

  router.delete('/', authRequired, async (req, res) => {
    db.prepare('DELETE FROM resumes WHERE user_id = ?').run(req.user.id);
    await rag.delete(req.user.id).catch((error) => {
      logger.warn('RAG index deletion failed', { requestId: req.id, error: error.message });
    });
    res.json({ deleted: true });
  });

  return router;
}
