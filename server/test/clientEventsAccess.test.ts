import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';

// Client error reports must come from a signed-in user with a valid CSRF token, or they are refused.
const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');

let config: Config;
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
  const testConfig = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  config = { ...testConfig, env: 'production' };
  db = createPool(testConfig);
  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('event-campus', 'Event campus') RETURNING id")).rows[0].id;
  await db.query(
    "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('event-student@x.test', 'Event student', 'student', $1, $2)",
    [await hashPassword(PASSWORD), college]
  );
  const httpServer = createServer();
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  httpServer.on('request', createApp({ config, db, hub, releaseRevision: 'test' }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  hub?.close?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

async function signIn() {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-campusbus-proxy-key': proxyKey },
    body: JSON.stringify({ email: 'event-student@x.test', password: PASSWORD, role: 'student' })
  });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  const body = (await r.json()) as { csrfToken: string };
  return { cookie, csrf: body.csrfToken };
}

const payload = { kind: 'client_error', route: '/student', errorName: 'TypeError' };

describe('client event access', () => {
  it('refuses an anonymous report', async () => {
    const r = await fetch(`${base}/api/client-events`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-campusbus-proxy-key': proxyKey },
      body: JSON.stringify(payload)
    });
    expect(r.status).toBe(401);
  });

  it('refuses a signed-in report without the CSRF token', async () => {
    const { cookie } = await signIn();
    const r = await fetch(`${base}/api/client-events`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, 'x-campusbus-proxy-key': proxyKey },
      body: JSON.stringify(payload)
    });
    expect(r.status).toBe(403);
  });

  it('accepts a signed-in report with the CSRF token, and rejects unknown fields', async () => {
    const { cookie, csrf } = await signIn();
    const headers = { origin: ORIGIN, 'content-type': 'application/json', cookie, 'x-csrf-token': csrf, 'x-campusbus-proxy-key': proxyKey };
    const ok = await fetch(`${base}/api/client-events`, { method: 'POST', headers, body: JSON.stringify(payload) });
    expect(ok.status).toBe(204);
    const extra = await fetch(`${base}/api/client-events`, { method: 'POST', headers, body: JSON.stringify({ ...payload, message: 'free text is refused' }) });
    expect(extra.status).toBe(400);
  });
});
