import multer from 'multer';
import { AppError } from '../utils/errors.js';

/** Convert known errors into safe JSON responses. */
export function errorHandler({ logger, config }) {
  // eslint-disable-next-line no-unused-vars
  return function handleError(err, req, res, next) {
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `Resume exceeds the ${config.maxUploadMb} MB limit.`
          : `Upload failed: ${err.message}`;
      return res.status(status).json({ error: message, code: err.code, requestId: req.id });
    }

    if (err instanceof AppError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
        requestId: req.id
      });
    }

    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON body.', requestId: req.id });
    }

    logger.error('Unhandled request error', {
      requestId: req.id,
      error: err?.message,
      stack: config.isProduction ? undefined : err?.stack
    });

    return res.status(500).json({
      error: config.isProduction ? 'Something went wrong.' : err?.message || 'Something went wrong.',
      requestId: req.id
    });
  };
}

export function notFound(req, res) {
  res.status(404).json({ error: `Not found: ${req.method} ${req.path}`, requestId: req.id });
}
