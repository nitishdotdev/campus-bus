import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { migrate } from '../src/cli/migrate.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createPlatformSession, createSession, SESSION_COOKIE } from '../src/lib/sessions.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { analyticsRange } from '../src/services/platformAnalytics.js';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PATH = '/api/super-admin/analytics';
const RANGE = '?start=2020-02-29&end=2020-03-01';

let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;
let owner: number;
let tenantAdmin: number;
let excluded: number;
let platformCookie: string;

const cookie = (token: string) => `${SESSION_COOKIE}=${token}`;

async function call(query = RANGE, sessionCookie?: string) {
  const headers = new Headers({ origin: ORIGIN });
  if (sessionCookie) headers.set('cookie', sessionCookie);
  return fetch(base + PATH + query, { headers });
}

describe('analytics date validation', () => {
  const midnightIST = new Date('2020-03-01T18:30:00.000Z');

  it('uses India calendar dates and fills seven default day buckets', () => {
    expect(analyticsRange({}, new Date(midnightIST.getTime() - 1))).toEqual({
      start: '2020-02-24', end: '2020-03-01', timezone: 'Asia/Kolkata'
    });
    expect(analyticsRange({}, midnightIST)).toEqual({
      start: '2020-02-25', end: '2020-03-02', timezone: 'Asia/Kolkata'
    });
  });

  it('rejects partial, impossible, future, overlong, reversed, duplicate and unexpected parameters', () => {
    for (const query of [
      { start: '2020-02-01' },
      { start: '2020-02-30', end: '2020-03-01' },
      { start: '2020-02-29', end: '2020-03-03' },
      { start: '2019-12-01', end: '2020-03-01' },
      { start: '2020-03-01', end: '2020-02-29' },
      { start: ['2020-02-29', '2020-02-28'], end: '2020-03-01' },
      { start: '2020-02-29', end: '2020-03-01', collegeId: '1' }
    ]) {
      expect(() => analyticsRange(query, midnightIST)).toThrow();
    }
  });

  it('allows up to exactly 90 inclusive days', () => {
    expect(analyticsRange({ start: '2019-12-04', end: '2020-03-02' }, midnightIST)).toMatchObject({
      start: '2019-12-04', end: '2020-03-02'
    });
    expect(() => analyticsRange({ start: '2019-12-03', end: '2020-03-02' }, midnightIST)).toThrow();
  });

  it('keeps malformed exclusion settings separate from core startup', () => {
    const config = (value?: string) => loadConfig({
      NODE_ENV: 'test', DATABASE_URL: TEST_DB, ANALYTICS_EXCLUDED_ACCOUNT_IDS: value
    }).analyticsExcludedAccountIds;
    expect(config()).toBeUndefined();
    expect(config('7, 9, 7')).toEqual([7, 9]);
    expect(config('1,bad')).toBeNull();
    expect(config('9007199254740992')).toBeNull();
  });
});

describe('platform analytics on migrated PostgreSQL', () => {
  beforeAll(async () => {
    const dbAdmin = new pg.Client({ connectionString: TEST_DB });
    await dbAdmin.connect();
    await dbAdmin.query('DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await dbAdmin.end();
    await migrate(TEST_DB, false, () => undefined);

    const fixtureConfig = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN });
    db = createPool(fixtureConfig);
    const college = await db.query<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'");
    const mainCollege = college.rows[0]!.id;
    const otherCollege = (await db.query<{ id: number }>(
      "INSERT INTO colleges (slug, name) VALUES ('analytics-campus', 'Analytics Campus') RETURNING id"
    )).rows[0]!.id;

    async function user(email: string, role: string, collegeId: number, date: string, status = 'active') {
      return (await db.query<{ id: number }>(
        `INSERT INTO users (email, full_name, role, password_hash, college_id, status, created_at)
         VALUES ($1, 'Fixture', $2, 'unused-test-hash', $3, $4, $5) RETURNING id`,
        [email, role, collegeId, status, date]
      )).rows[0]!.id;
    }
    owner = await user('hidden-owner@analytics.test', 'admin', mainCollege, '2020-02-29T14:00:00Z');
    tenantAdmin = await user('hidden-tenant@analytics.test', 'admin', otherCollege, '2020-01-01T14:00:00Z');
    const driver = await user('hidden-driver@analytics.test', 'driver', mainCollege, '2020-01-01T14:00:00Z');
    excluded = await user('hidden-smoke@analytics.test', 'driver', otherCollege, '2020-02-29T14:00:00Z');
    await user('hidden-student@analytics.test', 'student', mainCollege, '2020-02-28T18:30:00Z');
    await user('hidden-disabled@analytics.test', 'student', otherCollege, '2020-03-01T18:30:00Z', 'disabled');
    await db.query('INSERT INTO platform_admins (user_id) VALUES ($1)', [owner]);

    async function assign(collegeId: number, driverId: number) {
      const bus = (await db.query<{ id: number }>(
        "INSERT INTO buses (college_id, code, capacity) VALUES ($1, 'BUS', 40) RETURNING id", [collegeId]
      )).rows[0]!.id;
      const route = (await db.query<{ id: number }>(
        "INSERT INTO routes (college_id, code, name) VALUES ($1, 'ROUTE', 'Route One') RETURNING id", [collegeId]
      )).rows[0]!.id;
      const id = (await db.query<{ id: number }>(
        'INSERT INTO assignments (college_id, driver_id, bus_id, route_id) VALUES ($1,$2,$3,$4) RETURNING id',
        [collegeId, driverId, bus, route]
      )).rows[0]!.id;
      return [collegeId, id, driverId, bus, route];
    }

    async function trip(fields: number[], source: string, start: string, end?: string, reason?: string) {
      await db.query(
        `INSERT INTO trips (college_id, assignment_id, driver_id, bus_id, route_id, source, status, started_at, ended_at, end_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [...fields, source, end ? 'ended' : 'active', start, end ?? null, reason ?? null]
      );
    }
    const mainFleet = await assign(mainCollege, driver);
    const otherFleet = await assign(otherCollege, excluded);
    await trip(mainFleet, 'production', '2020-02-29T18:20:00Z', '2020-02-29T18:35:00Z', 'completed');
    await trip(mainFleet, 'production', '2020-03-01T06:00:00Z', '2020-03-01T07:00:00Z', 'administrative');
    await trip(mainFleet, 'simulated', '2020-03-01T07:00:00Z', '2020-03-01T08:00:00Z', 'completed');
    await trip(mainFleet, 'production', '2020-03-01T08:00:00Z');
    await trip(otherFleet, 'production', '2020-03-01T09:00:00Z');

    server = createServer();
    hub = attachRealtime(server, { db, allowedOrigins: fixtureConfig.appOrigins });
    server.on('request', createApp({
      config: { ...fixtureConfig, analyticsExcludedAccountIds: [excluded] }, db, hub
    }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    platformCookie = cookie((await createPlatformSession(db, owner, new Date())).token);
  });

  afterAll(async () => {
    hub?.close?.();
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await db?.end();
  });

  it('rejects anonymous, ordinary college admin and college-scoped platform owners', async () => {
    expect((await call()).status).toBe(401);
    for (const userId of [tenantAdmin, owner]) {
      const session = await createSession(db, userId, 60_000, 'college');
      expect((await call(RANGE, cookie(session.token))).status).toBe(403);
    }
  });

  it('returns accurate private aggregates without names, emails, identifiers or fixture activity', async () => {
    const response = await call(RANGE, platformCookie);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const body = await response.json();
    expect(body).toEqual({
      asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.{12}Z$/),
      range: { start: '2020-02-29', end: '2020-03-01', timezone: 'Asia/Kolkata' },
      users: { total: 4, activeAccounts: 3, registrations: 1, byRole: { student: 2, driver: 1, admin: 1 } },
      colleges: { total: 2, activeStatus: 2, operationallyActive: 1 },
      buses: { total: 2, inService: 2, running: 1 },
      trips: { active: 1, started: 3, completed: 1 },
      daily: [
        { date: '2020-02-29', registrations: 1, tripsStarted: 1, tripsCompleted: 0 },
        { date: '2020-03-01', registrations: 0, tripsStarted: 2, tripsCompleted: 1 }
      ],
      coverage: { accountExclusionsConfigured: true, engagement: 'not_collected' }
    });
    expect(JSON.stringify(body)).not.toMatch(/hidden-|analytics\.test|Route One/);
    const duplicate = await call(RANGE, platformCookie);
    expect(await duplicate.json()).toEqual(body);
  });

  it('fired range validation before reading aggregates', async () => {
    expect((await call(RANGE + '&collegeId=1', platformCookie)).status).toBe(400);
    expect((await call(RANGE + '&start=2020-02-25', platformCookie)).status).toBe(400);
  });

  it('returns zero-valued day buckets without inventing engagement records', async () => {
    const response = await call('?start=2020-01-02&end=2020-01-02', platformCookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      daily: [{ date: '2020-01-02', registrations: 0, tripsStarted: 0, tripsCompleted: 0 }],
      coverage: { engagement: 'not_collected' }
    });
  });

  it('re-checks the platform grant before returning cached aggregates', async () => {
    await db.query('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1', [owner]);
    expect([401, 403]).toContain((await call(RANGE, platformCookie)).status);
  });
});
