import { loadConfig } from './config.js';
import { createLogger } from './utils/logger.js';
import { createDb } from './db/index.js';
import { createRagService } from './rag/index.js';
import { createLlmRouter } from './llm/index.js';
import { createApp } from './app.js';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });

const db = createDb(config.dbPath);
const rag = createRagService({ config, logger });
const llm = createLlmRouter({ providerSettings: config.providerSettings, logger });

const health = llm.health();
if (!health.active) {
  logger.warn(
    'No LLM provider is configured. Add a free provider key or include demo in LLM_PROVIDERS. Chat will return a friendly 503.'
  );
} else {
  logger.info('LLM provider chain ready', {
    order: health.order,
    active: health.active,
    configured: health.available.filter((provider) => provider.configured).map((provider) => provider.name)
  });
}

const app = createApp({ config, db, logger, rag, llm });

const server = app.listen(config.port, () => {
  logger.info('TalentGPT v2 listening', {
    url: `http://localhost:${config.port}`,
    demoMode: config.demoMode,
    ragMode: config.ragMode,
    provider: health.active,
    model: health.available.find((provider) => provider.name === health.active)?.model || 'demo-agent',
    byok: config.byokEnabled,
    dailyLimit: config.dailyUserMessageLimit
  });
});

server.on('error', (error) => {
  logger.error('HTTP server error', { error: error.message });
  process.exitCode = 1;
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down', { signal });
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    error: reason instanceof Error ? reason.message : String(reason)
  });
});
process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { error: error.message, stack: error.stack });
  shutdown('uncaughtException');
});
