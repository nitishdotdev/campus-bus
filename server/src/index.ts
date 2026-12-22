import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openRuntimePools } from './db.js';
import { createApp } from './app.js';
import { openListenerClient } from './db.js';
import { attachRealtime } from './realtime/hub.js';
import { logger } from './lib/logger.js';
import { createSearchIntelligence } from './services/searchIntelligence.js';
import { advanceFounderReportSchedule } from './services/founderReportSchedule.js';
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
  if (process.env.MIGRATION_DATABASE_URL) throw new Error('Never supply migration credentials to the API');
  const { db, close } = await openRuntimePools(config);
  // Register Express first so Socket.IO can wrap the existing request listener
  // and handle its own requests without also passing them to Express.
  const httpServer = createServer((req, res) => app(req, res));
  // Session revocations are delivered over LISTEN, which a transaction-mode pooler cannot keep open.
  const pooledHost = new URL(config.databaseUrl).hostname.includes('-pooler');
  if (config.env === 'production' && pooledHost && !config.databaseDirectUrl) {
    logger.warn('DATABASE_URL uses a pooled host and DATABASE_DIRECT_URL is unset; the revocation listener uses the direct endpoint derived from it');
  }
  const hub = attachRealtime(httpServer, {
    db,
    allowedOrigins: config.appOrigins,
    thresholds: config.thresholds,
    listener: () => openListenerClient(config)
  });
  // Explicit opt-in on the existing production Render API. Never run live
  // provider sync on developer machines, previews, in CI, or on Vercel.
  const searchEnabled = config.env === 'production' &&
    process.env.RENDER === 'true' && process.env.SEARCH_SYNC_ENABLED === 'true';
  const readSearch = createSearchIntelligence({ env: searchEnabled ? process.env : {} });
  const app = createApp({
    config,
    db,
    hub,
    releaseRevision,
    readSearch,
    clientDir: path.resolve(here, '../../client/dist'),
    limits: {
      windowMs: config.loginWindowMs,
      loginFailuresPerAccount: config.loginFailuresPerAccount,
      loginPerIp: config.loginFailuresPerAddress
    }
  });

  let purging = false;
  const runRetention = () => {
    if (purging) return;
    purging = true;
    void purgeExpired(db, config.telemetryRetentionDays)
      .catch((err: unknown) => logger.error({ err: String(err) }, 'retention failed'))
      .finally(() => { purging = false; });
  };
  const retention = setInterval(runRetention, 60 * 60_000);
  retention.unref();
  runRetention();

  let founderReportTimer: ReturnType<typeof setInterval> | undefined;
  if (config.founderReportScheduleEnabled && config.analyticsExcludedAccountIds?.length) {
    let running = false;
    const tick = () => {
      if (running) return;
      running = true;
      void advanceFounderReportSchedule(db)
        .catch(() => logger.warn('Founder report schedule refresh failed'))
        .finally(() => { running = false; });
    };
    founderReportTimer = setInterval(tick, 60 * 60_000);
    founderReportTimer.unref();
    tick();
  }

  const refreshSearch = () => {
    void readSearch({}).catch(() => logger.warn('Search reporting refresh failed'));
  };
  // No additional worker or paid cron; a sleeping instance refreshes on
  // restart. A dashboard request may populate another date range on demand.
  const searchTimer = searchEnabled ? setInterval(refreshSearch, 60 * 60_000) : undefined;
  searchTimer?.unref();

  httpServer.listen(config.port, () => {
    if (searchEnabled) refreshSearch();
    logger.info({ port: config.port, env: config.env }, 'CampusBus API listening');
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    clearInterval(retention);
    clearInterval(founderReportTimer);
    clearInterval(searchTimer);
    const deadline = setTimeout(() => process.exit(1), 25_000);
    deadline.unref();
    try {
      await hub.close();
      await close();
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
      logger.warn({ err: err.message }, 'socket transport error contained');
      return;
    }
    logger.fatal({ err: err.message, stack: err.stack }, 'fatal error, exiting');
    process.exit(1);
  });
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  start().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
