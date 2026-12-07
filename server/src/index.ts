import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime/hub.js';
import { faultCategory, logger } from './lib/logger.js';
import { purgeExpired } from './services/retention.js';
import { isEntrypoint } from './lib/entry.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function start(): Promise<void> {
  const config = loadConfig();
  const releaseFile = new URL('./release-revision', import.meta.url);
  const releaseRevision = existsSync(releaseFile) ? readFileSync(releaseFile, 'utf8').trim() : '';
  if ((releaseRevision || process.env.RENDER === 'true') && !/^[a-f0-9]{40}$/.test(releaseRevision)) {
    throw new Error('The API build is missing a valid release revision.');
  }
  if (config.env === 'production' && config.trustProxy === 0) {
    // Without a trusted proxy every client address is the proxy's, so per-address limits are shared by all users.
    logger.warn({ trustProxy: config.trustProxy }, 'TRUST_PROXY is 0 in production; rate limits will treat all clients as one address behind a proxy');
  }
  const db = createPool(config);
  // Register Express first so Socket.IO can wrap the existing request listener
  // and handle its own requests without also passing them to Express.
  const httpServer = createServer((req, res) => app(req, res));
  const hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  const app = createApp({ config, db, hub, releaseRevision, clientDir: path.resolve(here, '../../client/dist') });

  const sweep = () => purgeExpired(db, config.telemetryRetentionDays)
    .catch((err: unknown) => logger.error({ category: faultCategory(err) }, 'retention failed'));
  const retention = setInterval(() => void sweep(), 60 * 60_000);
  retention.unref();
  void sweep();

  httpServer.listen(config.port, () => {
    logger.info({ port: config.port, env: config.env }, 'CampusBus API listening');
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    clearInterval(retention);
    const deadline = setTimeout(() => process.exit(1), 25_000);
    deadline.unref();
    try {
      await hub.close();
      await db.end();
    } catch {
      process.exitCode = 1;
      logger.error('shutdown did not complete cleanly');
    } finally {
      clearTimeout(deadline);
    }
  };
  // engine.io (Socket.IO) can throw ERR_HTTP_HEADERS_SENT when a long-polling response races
  // with a client disconnect. That error is contained to one connection, so log it and keep serving.
  process.on('uncaughtException', (err: NodeJS.ErrnoException) => {
    if (err.code === 'ERR_HTTP_HEADERS_SENT') {
      logger.warn({ category: 'headers_already_sent' }, 'socket transport error contained');
      return;
    }
    logger.fatal({ category: faultCategory(err) }, 'fatal error, exiting');
    process.exit(1);
  });
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  start().catch((err: unknown) => {
    logger.fatal({ category: faultCategory(err) }, 'API startup failed; verify configuration and database connectivity');
    process.exit(1);
  });
}
