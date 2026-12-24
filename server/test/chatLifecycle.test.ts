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
import { purgeExpired } from '../src/services/retention.js';

/**
 * Trip chat lifecycle as implemented: while a trip is active, members may post and read; once it ends,
 * the chat is read-only and members may still read history until the college's retention window passes.
 * Non-members get the same response as a missing trip.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;
let activeTrip: number;
let endedTrip: number;
let outsider: { email: string };

async function call(path: string, opts: { method?: string; body?: unknown; cookie?: string; csrf?: string } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, 'x-campusbus-proxy-key': proxyKey };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf && opts.method && opts.method !== 'GET') headers['x-csrf-token'] = opts.csrf;
  const r = await fetch(base + path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, body: await r.json().catch(() => null) as any, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

async function signIn(email: string, role: 'student' | 'driver' | 'admin') {
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: PASSWORD, role } });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken as string };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);
  config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  db = createPool(config);

  const college = (await db.query("INSERT INTO colleges (slug, name, chat_retention_days) VALUES ('chat-campus', 'Chat campus', 1) RETURNING id")).rows[0].id;
  const hash = await hashPassword(PASSWORD);
  const user = async (email: string, role: string) =>
    (await db.query('INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id', [email, email, role, hash, college])).rows[0].id as number;
  const driver = await user('chat-driver@x.test', 'driver');
  const member = await user('chat-member@x.test', 'student');
  await user('chat-outsider@x.test', 'student');
  outsider = { email: 'chat-outsider@x.test' };
  await user('chat-admin@x.test', 'admin');

  const bus = (await db.query("INSERT INTO buses (code, capacity, college_id) VALUES ('CHAT-1', 30, $1) RETURNING id", [college])).rows[0].id;
  const route = (await db.query("INSERT INTO routes (code, name, college_id) VALUES ('CHAT-R', 'CHAT-R', $1) RETURNING id", [college])).rows[0].id;
  await db.query('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [bus, college]);
  const assignment = (await db.query(
    'INSERT INTO assignments (driver_id, bus_id, route_id, active, college_id) VALUES ($1, $2, $3, true, $4) RETURNING id', [driver, bus, route, college]
  )).rows[0].id;
  activeTrip = (await db.query(
    "INSERT INTO trips (bus_id, route_id, driver_id, assignment_id, status, source, started_at, college_id) VALUES ($1, $2, $3, $4, 'active', 'production', now(), $5) RETURNING id",
    [bus, route, driver, assignment, college]
  )).rows[0].id;
  endedTrip = (await db.query(
    "INSERT INTO trips (bus_id, route_id, driver_id, assignment_id, status, source, started_at, ended_at, college_id) VALUES ($1, $2, $3, $4, 'ended', 'production', now() - interval '2 hours', now() - interval '1 hour', $5) RETURNING id",
    [bus, route, driver, assignment, college]
  )).rows[0].id;
  for (const trip of [activeTrip, endedTrip]) {
    await db.query('INSERT INTO chat_members (trip_id, user_id, college_id) VALUES ($1, $2, $3)', [trip, member, college]);
  }
  await db.query(
    "INSERT INTO chat_messages (trip_id, sender_id, body, college_id, created_at) VALUES ($1, $2, 'earlier message', $3, now() - interval '2 days')",
    [endedTrip, member, college]
  );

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

describe('trip chat lifecycle', () => {
  it('a member can post and read while the trip is active', async () => {
    const member = await signIn('chat-member@x.test', 'student');
    const posted = await call(`/api/chat/${activeTrip}/messages`, { method: 'POST', body: { message: 'on my way' }, cookie: member.cookie, csrf: member.csrf });
    expect(posted.status).toBe(201);
    const read = await call(`/api/chat/${activeTrip}/messages`, { cookie: member.cookie });
    expect(read.status).toBe(200);
  });

  it('after the trip ends, posting is refused and history stays readable for members', async () => {
    const member = await signIn('chat-member@x.test', 'student');
    const posted = await call(`/api/chat/${endedTrip}/messages`, { method: 'POST', body: { message: 'too late' }, cookie: member.cookie, csrf: member.csrf });
    expect(posted.status).toBe(409);
    expect(posted.body.error.code).toBe('CHAT_CLOSED');
    const read = await call(`/api/chat/${endedTrip}/messages`, { cookie: member.cookie });
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain('earlier message');
  });

  it('a non-member gets the same response for a real trip as for a missing one', async () => {
    const out = await signIn(outsider.email, 'student');
    const real = await call(`/api/chat/${activeTrip}/messages`, { cookie: out.cookie });
    const missing = await call('/api/chat/987654321/messages', { cookie: out.cookie });
    expect(real.status).toBe(missing.status);
    expect(real.body).toEqual(missing.body);
  });

  it('an admin session cannot read trip chat through the student route', async () => {
    const admin = await signIn('chat-admin@x.test', 'admin');
    const r = await call(`/api/chat/${activeTrip}/messages`, { cookie: admin.cookie });
    expect(r.status).toBe(403);
  });

  it('retention removes messages older than the college window and keeps recent ones', async () => {
    // Setup has one message two days old. Add one from just now; the college window is one day.
    const college = (await db.query('SELECT college_id FROM trips WHERE id = $1', [endedTrip])).rows[0].college_id;
    const sender = (await db.query("SELECT id FROM users WHERE email = 'chat-member@x.test'")).rows[0].id;
    await db.query("INSERT INTO chat_messages (trip_id, sender_id, body, college_id) VALUES ($1, $2, 'recent message', $3)", [endedTrip, sender, college]);
    const before = await db.query('SELECT body FROM chat_messages WHERE trip_id = $1 ORDER BY id', [endedTrip]);
    expect(before.rows.map((r) => r.body)).toEqual(['earlier message', 'recent message']);
    await purgeExpired(db, 7);
    const after = await db.query('SELECT body FROM chat_messages WHERE trip_id = $1 ORDER BY id', [endedTrip]);
    expect(after.rows.map((r) => r.body)).toEqual(['recent message']);
  });
});
