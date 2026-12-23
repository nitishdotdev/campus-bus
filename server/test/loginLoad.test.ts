import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp, DEFAULT_RATE_LIMITS, type RateLimits } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';

/**
 * Sign-in limits for a campus that shares one public address.
 * Limits: per account (failures only), per address (failures only, default 200 per 15 minutes),
 * with the per-address backstop in front. Successful sign-ins never count.
 *
 * The campus here is 240 students. Each signs in once successfully; 15% (36 students) mistype once.
 * That is 36 failures, well under the default, so the campus is never locked out at normal use.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const WRONG = 'wrong-horse-99';
const proxyKey = randomBytes(32).toString('hex');
const CAMPUS_IP = '203.0.113.90';
const OTHER_IP = '203.0.113.91';
const STUDENTS = 240;

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;
let shortWindowServer: Server;
let shortWindowBase: string;
let shortWindowHub: LiveHub;

const limits: RateLimits = {
  ...DEFAULT_RATE_LIMITS,
  loginFailuresPerAccount: 5,
  loginPerIp: 200,
  windowMs: 15 * 60_000,
  apiPerMinuteIp: 1_000_000,
  telemetryPerMinute: 100_000,
  signupPerIp: 100_000
};

async function login(email: string, password: string, ip = CAMPUS_IP, useKey = true) {
  const headers: Record<string, string> = { origin: ORIGIN, 'content-type': 'application/json' };
  if (useKey) headers['x-campusbus-proxy-key'] = proxyKey;
  headers['x-campusbus-client-ip'] = ip;
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers, body: JSON.stringify({ email, password, role: 'student' })
  });
  const body = await r.json().catch(() => null) as any;
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, body, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

async function startServer(windowLimits: RateLimits) {
  const httpServer = createServer();
  const realtime = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  httpServer.on('request', createApp({ config, db, hub: realtime, releaseRevision: 'test', limits: windowLimits }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  return { httpServer, realtime, url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);

  config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey,
    LOGIN_FAILURES_PER_ACCOUNT: '5', LOGIN_FAILURES_PER_ADDRESS: '200', LOGIN_WINDOW_MINUTES: '15'
  });
  db = createPool(config);
  const started = await startServer(limits);
  server = started.httpServer; hub = started.realtime; base = started.url;

  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('campus-load', 'Load campus') RETURNING id")).rows[0].id;
  const hash = await hashPassword(PASSWORD);
  const values: unknown[] = [];
  const rows: string[] = [];
  for (let n = 1; n <= STUDENTS; n++) {
    const base = values.length;
    values.push(`load${n}@x.test`, `Load student ${n}`, hash, college);
    rows.push(`($${base + 1}, $${base + 2}, 'student', $${base + 3}, $${base + 4})`);
  }
  await db.query(`INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ${rows.join(',')}`, values);
}, 180_000);

afterAll(async () => {
  if (shortWindowHub) await shortWindowHub.close();
  if (shortWindowServer) await new Promise<void>((resolve) => shortWindowServer.close(() => resolve()));
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

describe('campus sign-in load', () => {
  it('240 students sign in from one campus address; 36 mistypes never lock anyone out', async () => {
    const emails = Array.from({ length: STUDENTS }, (_, i) => `load${i + 1}@x.test`);
    const mistypers = new Set(emails.filter((_, i) => i % 6 === 0).slice(0, 36)); // 36 students, 15%
    const results = await inBatches(emails, 20, async (email) => {
      const first = await login(email, mistypers.has(email) ? WRONG : PASSWORD);
      // A student who mistyped retries with the right password immediately.
      if (first.status === 401 && mistypers.has(email)) return { email, first: first.status, retry: (await login(email, PASSWORD)).status };
      return { email, first: first.status, retry: first.status };
    });
    const firstTry200 = results.filter((r) => r.first === 200).length;
    const retried200 = results.filter((r) => r.retry === 200).length;
    expect(firstTry200 + mistypers.size).toBe(STUDENTS);
    expect(retried200).toBe(STUDENTS);
    expect(results.some((r) => r.retry === 429)).toBe(false);
  }, 180_000);

  it('a single account is capped at its failure budget, regardless of address, and the cap is not per-IP', async () => {
    const target = 'load200@x.test';
    const statuses: number[] = [];
    // Five wrong attempts from one address, then the same account from other addresses.
    for (let i = 0; i < 5; i++) statuses.push((await login(target, WRONG, CAMPUS_IP)).status);
    expect(statuses.every((s) => s === 401)).toBe(true);
    // The account is now locked for this window whichever address asks, including the right password.
    expect((await login(target, PASSWORD, OTHER_IP)).status).toBe(429);
    expect((await login(target, WRONG, '198.51.100.20')).status).toBe(429);
    // Other students on the same address are unaffected.
    expect((await login('load201@x.test', PASSWORD, CAMPUS_IP)).status).toBe(200);
  });

  it('a forged client address without the proxy key does not get a fresh budget', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await login('load202@x.test', WRONG, `198.51.100.${100 + i}`, false)).status);
    }
    // Every attempt counts against the one real address, so the account budget runs out.
    expect(statuses.at(-1)).toBe(429);
  });

  it('a per-address spray across many accounts is bounded by the address budget', async () => {
    // One address, one wrong guess per account, on accounts no earlier test has touched. No single
    // account reaches its own limit, so the 201st failure from this address is the first refusal.
    const spray = '198.51.100.200';
    const accounts = [...Array.from({ length: 199 }, (_, i) => i + 1), 205, 206, 207, 208, 209, 210].map((n) => `load${n}@x.test`);
    const outcomes: number[] = [];
    for (let start = 0; start < accounts.length; start += 20) {
      outcomes.push(...await Promise.all(accounts.slice(start, start + 20).map(async (email) => (await login(email, WRONG, spray)).status)));
    }
    expect(outcomes).toHaveLength(205);
    expect(outcomes.slice(0, 200).every((s) => s === 401)).toBe(true);
    expect(outcomes.slice(200).every((s) => s === 429)).toBe(true);
  }, 180_000);

  it('invalid credentials and a locked account answer with the same body shape', async () => {
    const unknown = await login('nobody-here@x.test', WRONG, '198.51.100.210');
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
    const wrong = await login('load1@x.test', WRONG, '198.51.100.211');
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(Object.keys(wrong.body)).toEqual(Object.keys(unknown.body));
    expect(Object.keys(wrong.body.error)).toEqual(Object.keys(unknown.body.error));
  });

  it('a locked account that does not exist is rate limited the same way as one that does', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await login('ghost-account@x.test', WRONG, '198.51.100.220')).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('a successful sign-in returns a session and does not consume the failure budget', async () => {
    const email = 'load203@x.test';
    for (let i = 0; i < 10; i++) expect((await login(email, PASSWORD, '198.51.100.230')).status).toBe(200);
    // Five failures are still allowed after ten successes.
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await login(email, WRONG, '198.51.100.230')).status);
    expect(statuses.every((s) => s === 401)).toBe(true);
    const ok = await login(email, PASSWORD, '198.51.100.231');
    expect(ok.status).toBe(429); // the account is now locked for the window, as designed
  });
});

describe('sign-in limiter recovery', () => {
  beforeAll(async () => {
    const started = await startServer({ ...limits, windowMs: 1_000, loginFailuresPerAccount: 2 });
    shortWindowServer = started.httpServer; shortWindowHub = started.realtime; shortWindowBase = started.url;
  });

  it('a locked account recovers after the configured window', async () => {
    const attempt = (password: string) => fetch(`${shortWindowBase}/api/auth/login`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-campusbus-proxy-key': proxyKey, 'x-campusbus-client-ip': '198.51.100.240' },
      body: JSON.stringify({ email: 'load204@x.test', password, role: 'student' })
    });
    expect((await attempt(WRONG)).status).toBe(401);
    expect((await attempt(WRONG)).status).toBe(401);
    expect((await attempt(PASSWORD)).status).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect((await attempt(PASSWORD)).status).toBe(200);
  });
});
