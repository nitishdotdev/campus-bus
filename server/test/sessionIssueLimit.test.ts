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

/**
 * Session issuance is capped per account. Every sign-in creates a session row, so an account must not be
 * able to mint sessions faster than a person could sign in on several devices. Successful and failed
 * attempts both count, which also means a guessing run cannot probe past the cap.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');
const ISSUE_LIMIT = 3;

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

async function login(email: string, password: string, ip: string): Promise<{ status: number }> {
  const r = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: {
      origin: ORIGIN, 'content-type': 'application/json',
      'x-campusbus-proxy-key': proxyKey, 'x-campusbus-client-ip': ip
    },
    body: JSON.stringify({ email, password, role: 'student' })
  });
  return { status: r.status };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);
  config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey,
    ALLOW_SIMULATED_GPS: 'true', GEOFENCE_DWELL_MS: '5000'
  });
  db = createPool(config);
  const httpServer = createServer();
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  const app = createApp({
    config, db, hub, releaseRevision: randomBytes(20).toString('hex'),
    limits: {
      loginFailuresPerAccount: 500, loginPerIp: 100_000, signupPerIp: 100_000, telemetryPerMinute: 100_000,
      apiPerMinuteIp: 100_000, apiPerMinuteAccount: 100_000, sessionIssuePerAccount: ISSUE_LIMIT
    }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  const hash = await hashPassword(PASSWORD);
  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('issue-campus', 'Issue campus') RETURNING id")).rows[0].id;
  await db.query("INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('issue@x.test', 'Issue', 'student', $1, $2)", [hash, college]);
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

describe('session issuance cap', () => {
  it('refuses sign-ins beyond the per-account cap, even from fresh addresses', async () => {
    const statuses: number[] = [];
    const addresses = ['issue@x.test', 'Issue@x.test', ' issue@x.test ', 'ISSUE@X.TEST', '  issue@x.test'];
    for (const [i, email] of addresses.entries()) {
      statuses.push((await login(email, PASSWORD, `198.51.100.${10 + i}`)).status);
    }
    expect(statuses.slice(0, ISSUE_LIMIT)).toEqual([200, 200, 200]);
    expect(statuses.slice(ISSUE_LIMIT)).toEqual([429, 429]);
  });

  it('counts failed attempts too, so a guessing run cannot probe past the cap', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 2; i++) statuses.push((await login('issue@x.test', 'wrong-password-1', `203.0.113.${100 + i}`)).status);
    expect(statuses.every((s) => s === 429)).toBe(true);
  });
});
