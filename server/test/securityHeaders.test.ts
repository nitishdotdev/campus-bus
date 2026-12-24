import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';

/** Checks the headers a real response carries, not only the middleware source. */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const proxyKey = randomBytes(32).toString('hex');
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  db = createPool(config);
  const httpServer = createServer();
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  httpServer.on('request', createApp({ config, db, hub, releaseRevision: 'test' }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

describe('backend response headers', () => {
  it('sends the hardening headers on an API response', async () => {
    const r = await fetch(`${base}/api/config`, { headers: { origin: ORIGIN, 'x-campusbus-proxy-key': proxyKey } });
    // Read the body so the keep-alive connection closes; an unread body keeps the server open at teardown.
    await r.text();
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(r.headers.get('content-security-policy')).toContain("object-src 'none'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('permissions-policy')).toContain('geolocation=(self)');
    expect(r.headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });
});
