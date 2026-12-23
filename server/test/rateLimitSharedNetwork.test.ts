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
 * Students on one campus network share one public address. Their authenticated traffic must draw on
 * their own budgets, so one busy student cannot lock out the rest. Anonymous traffic is still limited
 * per address.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');
const CAMPUS_IP = '203.0.113.50';
const PER_USER_LIMIT = 4;

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

async function call(path: string, opts: { cookie?: string; method?: string; body?: unknown; ip?: string } = {}) {
  const headers: Record<string, string> = {
    origin: ORIGIN, 'x-campusbus-proxy-key': proxyKey, 'x-campusbus-client-ip': opts.ip ?? CAMPUS_IP
  };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

async function studentCookie(email: string, ip?: string): Promise<string> {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: PASSWORD, role: 'student' }, ip });
  if (r.status !== 200 || !r.cookie) throw new Error(`login ${email}: ${r.status}`);
  return r.cookie;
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
      sessionIssuePerAccount: 100_000, apiPerMinuteIp: PER_USER_LIMIT, apiPerMinuteAccount: PER_USER_LIMIT * 3
    }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  const hash = await hashPassword(PASSWORD);
  const college = (await db.query("SELECT id FROM colleges WHERE slug = 'existing-campus'")).rows[0]?.id
    ?? (await db.query("INSERT INTO colleges (slug, name) VALUES ('existing-campus', 'Existing campus') RETURNING id")).rows[0].id;
  for (const n of [1, 2, 3, 4, 5]) {
    await db.query("INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, 'student', $3, $4)",
      [`campus${n}@x.test`, `Student ${n}`, hash, college]);
  }
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

describe('shared campus address', () => {
  it('one busy student does not exhaust the budget of other students behind the same address', async () => {
    const busy = await studentCookie('campus1@x.test');
    const quiet = await studentCookie('campus2@x.test');
    // The busy student uses up their own budget, then gets a clean refusal.
    const busyStatuses: number[] = [];
    for (let i = 0; i < PER_USER_LIMIT + 2; i++) busyStatuses.push((await call('/api/buses', { cookie: busy })).status);
    expect(busyStatuses.at(-1)).toBe(429);
    // Another student on the same address is unaffected.
    expect((await call('/api/buses', { cookie: quiet })).status).toBe(200);
  });

  it('one account signed in from two browsers gets a budget for each session', async () => {
    // A second sign-in is a second client: its own browser, its own session. Exhausting the first must not
    // refuse the second, and the first must still be refused once its own budget is used up.
    // Own address, so the per-address backstop shared with the tests above cannot decide this one.
    const ip = '203.0.113.60';
    const first = await studentCookie('campus3@x.test', ip);
    const second = await studentCookie('campus3@x.test', ip);
    expect(first).not.toBe(second);
    const firstStatuses: number[] = [];
    for (let i = 0; i < PER_USER_LIMIT + 2; i++) firstStatuses.push((await call('/api/buses', { cookie: first, ip })).status);
    expect(firstStatuses.at(-1)).toBe(429);
    expect((await call('/api/buses', { cookie: second, ip })).status).toBe(200);
  });

  it('one account cannot multiply its budget by signing in more sessions', async () => {
    // Each session stays within its own budget, but the account as a whole is capped. Four sessions, three
    // calls each, uses the account's 12 requests. A fifth session of the same account is then refused.
    const ip = '203.0.113.61';
    const cookies: string[] = [];
    // Each sign-in comes from its own address, as separate devices would. Anonymous sign-ins are budgeted per
    // address, so one address would refuse the fourth sign-in before the account budget is even reached.
    for (let i = 0; i < 4; i++) cookies.push(await studentCookie('campus4@x.test', `203.0.113.${70 + i}`));
    for (const cookie of cookies) {
      for (let i = 0; i < 3; i++) expect((await call('/api/buses', { cookie, ip })).status).toBe(200);
    }
    const fifth = await studentCookie('campus4@x.test', '203.0.113.80');
    const refused = await call('/api/buses', { cookie: fifth, ip });
    expect(refused.status).toBe(429);
    // Other accounts on the same address are unaffected by this account's exhaustion.
    expect((await call('/api/buses', { cookie: await studentCookie('campus5@x.test', '203.0.113.81'), ip })).status).toBe(200);
  });

  it('anonymous traffic from one address is still limited', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < PER_USER_LIMIT + 3; i++) statuses.push((await call('/api/config', { ip: '198.51.100.77' })).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it('a session cookie that is not valid does not get a fresh budget', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < PER_USER_LIMIT + 3; i++) {
      statuses.push((await call('/api/config', { cookie: `session=forged-${i}-${randomBytes(8).toString('hex')}`, ip: '198.51.100.78' })).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});
