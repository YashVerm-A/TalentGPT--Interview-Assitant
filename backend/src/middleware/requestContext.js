import { randomUUID } from 'node:crypto';

/** Attach a request ID and emit one structured access log line per request. */
export function requestContext({ logger }) {
  return function requestId(req, res, next) {
    req.id = req.get('x-request-id') || randomUUID();
    res.setHeader('x-request-id', req.id);
    const started = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/assets/') || req.path.endsWith('.css') || req.path.endsWith('.js')) return;
      logger.info('request', {
        requestId: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration_ms: Date.now() - started
      });
    });
    next();
  };
}
