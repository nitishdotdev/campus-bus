import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { migrate } from '../src/cli/migrate.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createPlatformSession, createSession, SESSION_COOKIE } from '../src/lib/sessions.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { analyticsRange, platformAnalytics } from '../src/services/platformAnalytics.js';
import { observeMeaningfulActivity } from '../src/services/meaningfulActivity.js';
import { advanceFounderReportSchedule } from '../src/services/founderReportSchedule.js';
import { purgeExpired } from '../src/services/retention.js';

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
let mainStudent: number;
let mainDriver: number;
let mainRoute: number;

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
    await dbAdmin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await dbAdmin.end();
    await migrate(TEST_DB, false, () => undefined);

    const fixtureConfig = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN });
    db = createPool(fixtureConfig);
    const college = await db.query<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'");
    const mainCollege = college.rows[0]!.id;
    await db.query("UPDATE colleges SET created_at = '2020-02-28T18:30:00Z' WHERE id = $1", [mainCollege]);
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
    mainDriver = await user('hidden-driver@analytics.test', 'driver', mainCollege, '2020-01-01T14:00:00Z');
    excluded = await user('hidden-smoke@analytics.test', 'driver', otherCollege, '2020-02-29T14:00:00Z');
    mainStudent = await user('hidden-student@analytics.test', 'student', mainCollege, '2020-02-28T18:30:00Z');
    await db.query("UPDATE users SET student_enrollment_method = 'self_declared' WHERE id = $1", [mainStudent]);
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
    const mainFleet = await assign(mainCollege, mainDriver);
    mainRoute = mainFleet[4]!;
    const otherFleet = await assign(otherCollege, excluded);
    await trip(mainFleet, 'production', '2020-02-29T18:20:00Z', '2020-02-29T18:35:00Z', 'completed');
    await trip(mainFleet, 'production', '2020-03-01T06:00:00Z', '2020-03-01T07:00:00Z', 'administrative');
    await trip(mainFleet, 'production', '2020-02-25T05:00:00Z', '2020-03-01T05:59:00Z');
    await trip(mainFleet, 'simulated', '2020-03-01T07:00:00Z', '2020-03-01T08:00:00Z', 'completed');
    await trip(mainFleet, 'production', '2020-03-01T08:00:00Z');
    await trip(otherFleet, 'production', '2020-03-01T09:00:00Z');

    server = createServer();
    hub = attachRealtime(server, { db, allowedOrigins: fixtureConfig.appOrigins });
    server.on('request', createApp({
      config: { ...fixtureConfig, analyticsExcludedAccountIds: [excluded], analyticsActivityEnabled: true, founderReportScheduleEnabled: true }, db, hub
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

  it('protects search reports and refuses property overrides or tenant filters', async () => {
    const search = (query = '', session?: string) => fetch(base + PATH + '/search' + query, {
      headers: session ? { origin: ORIGIN, cookie: session } : { origin: ORIGIN },
    });
    expect((await search()).status).toBe(401);
    const collegeCookie = cookie((await createSession(db, tenantAdmin, 60_000, 'college')).token);
    expect((await search('', collegeCookie)).status).toBe(403);
    const response = await search(RANGE, platformCookie);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({
      property: 'https://mycampusbus.vercel.app/',
      range: { start: '2020-02-29', end: '2020-03-01' },
      google: { status: 'not_configured' }, bing: { status: 'not_configured' },
    });
    expect((await search(RANGE + '&siteUrl=https://example.org/', platformCookie)).status).toBe(400);
    expect((await search(RANGE + '&collegeId=2', platformCookie)).status).toBe(400);
  });

  it('returns accurate private aggregates without names, emails, identifiers or fixture activity', async () => {
    const response = await call(RANGE, platformCookie);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const body = await response.json();
    expect(body).toEqual({
      asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.{12}Z$/),
      range: { start: '2020-02-29', end: '2020-03-01', timezone: 'Asia/Kolkata' },
      users: { total: 4, activeAccounts: 3, registrations: 1, studentEnrollmentPaths: { publicDirectory: 1, invitation: 0, unknown: 0 }, byRole: { student: 2, driver: 1, admin: 1 } },
      colleges: { total: 2, activeStatus: 2, operationallyActive: 1 },
      buses: { total: 2, inService: 2, running: 1 },
      trips: { active: 1, started: 3, completed: 1 },
      operations: {
        classifiedTripEndings: 2, administrativelyEndedTrips: 1, unclassifiedTripEndings: 1,
        newlyRegisteredColleges: 1, newlyRegisteredCollegesWithCompletedTrip: 1
      },
      daily: [
        { date: '2020-02-29', registrations: 1, tripsStarted: 1, tripsCompleted: 0 },
        { date: '2020-03-01', registrations: 0, tripsStarted: 2, tripsCompleted: 1 }
      ],
      engagement: {
        firstRecordedOn: null, retainedSince: expect.any(String), windowEnd: '2020-03-01',
        dailyActiveUsers: null, weeklyActiveUsers: null, monthlyActiveUsers: null,
        weeklyActiveStudents: null, firstObservedAccounts: null,
        acquisition: [],
        features: { studentRouteSavers: null, studentLiveRouteViewers: null, driverTripStarters: null, collegeAdminAssignmentCreators: null },
        signupCohort: { activationEligible: 0, activatedWithinSevenDays: 0, returns: [
          { day: 1, eligibleAccounts: 0, returnedAccounts: 0 },
          { day: 7, eligibleAccounts: 0, returnedAccounts: 0 },
          { day: 30, eligibleAccounts: 0, returnedAccounts: 0 }
        ] },
        retention: {
          snapshotThrough: '2020-03-01', firstEligibleCohortDay: null, returns: [
            { day: 1, eligibleAccounts: 0, returnedAccounts: 0 },
            { day: 7, eligibleAccounts: 0, returnedAccounts: 0 },
            { day: 30, eligibleAccounts: 0, returnedAccounts: 0 }
          ]
        }
      },
      coverage: { accountExclusionsConfigured: true, engagement: 'limited_actions' }
    });
    expect(JSON.stringify(body)).not.toMatch(/hidden-|analytics\.test|Route One/);
    const duplicate = await call(RANGE, platformCookie);
    expect(await duplicate.json()).toEqual({ ...body, asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.{12}Z$/) });
  });

  it('fired range validation before reading aggregates', async () => {
    expect((await call(RANGE + '&collegeId=1', platformCookie)).status).toBe(400);
    expect((await call(RANGE + '&start=2020-02-25', platformCookie)).status).toBe(400);
  });

  it('returns zero-valued day buckets without inventing engagement records', async () => {
    const response = await call('?start=2020-01-02&end=2020-01-02', platformCookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      operations: {
        classifiedTripEndings: 0, administrativelyEndedTrips: 0, unclassifiedTripEndings: 0,
        newlyRegisteredColleges: 0, newlyRegisteredCollegesWithCompletedTrip: 0
      },
      daily: [{ date: '2020-01-02', registrations: 0, tripsStarted: 0, tripsCompleted: 0 }],
      coverage: { engagement: 'limited_actions' }
    });
  });

  it('records only committed Student route saves, once per IST day', async () => {
    const session = await createSession(db, mainStudent, 60_000, 'college');
    const save = (routeId: number) => fetch(base + '/api/saved-routes/' + routeId, {
      method: 'PUT',
      headers: { origin: ORIGIN, cookie: cookie(session.token), 'x-csrf-token': session.csrfToken }
    });
    const count = async () => (await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM meaningful_activity_days WHERE user_id = $1', [mainStudent]
    )).rows[0]!.n;
    expect((await save(99_999)).status).toBe(404);
    expect(await count()).toBe(0);
    const choice = (method: 'PUT' | 'DELETE', body?: object) => fetch(base + '/api/analytics-consent', {
      method,
      headers: { origin: ORIGIN, cookie: cookie(session.token), 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    expect((await choice('PUT', { purposeVersion: 3 })).status).toBe(403);
    await db.query("INSERT INTO analytics_eligibility (user_id, attested_at, expires_at) VALUES ($1, now() - interval '96 days', now() + interval '1 day')", [mainStudent]);
    expect((await choice('PUT', { purposeVersion: 3 })).status).toBe(204);
    expect((await choice('PUT', { purposeVersion: 3 })).status).toBe(204);
    expect((await save(mainRoute)).status).toBe(204);
    await vi.waitFor(async () => expect(await count()).toBe(1));
    expect((await save(mainRoute)).status).toBe(204);
    expect(await count()).toBe(1);
  });

  it('refuses opt-out and fixture writes, and returns no incomplete-window totals', async () => {
    observeMeaningfulActivity(db, { analyticsActivityEnabled: false, analyticsExcludedAccountIds: [excluded] }, {
      id: mainDriver, role: 'driver'
    });
    observeMeaningfulActivity(db, { analyticsActivityEnabled: true, analyticsExcludedAccountIds: [excluded] }, {
      id: excluded, role: 'driver'
    });
    const rows = await db.query<{ id: number }>('SELECT user_id AS id FROM meaningful_activity_days');
    expect(rows.rows).toEqual([{ id: mainStudent }]);
    const range = analyticsRange({});
    const body = await platformAnalytics(db, range, [excluded], true);
    expect(body).toMatchObject({
      engagement: {
        dailyActiveUsers: 1, weeklyActiveUsers: null, monthlyActiveUsers: null, firstObservedAccounts: null
      }
    });
    expect(await platformAnalytics(db, range, [excluded])).not.toHaveProperty('engagement');
  });

  it('calculates rolling unique counts, excludes fixture rows even if preexisting, and purges expired rows', async () => {
    await db.query(`INSERT INTO analytics_eligibility (user_id, attested_at, expires_at)
      SELECT fixture, now() - interval '96 days', now() + interval '1 day' FROM unnest($1::bigint[]) AS fixture
      ON CONFLICT (user_id) DO NOTHING`, [[mainDriver, excluded]]);
    await db.query(`INSERT INTO analytics_consents (user_id, purpose_version, granted_at)
      SELECT fixture, 3, now() - interval '95 days' FROM unnest($1::bigint[]) AS fixture`, [[mainDriver, excluded]]);
    await db.query("UPDATE analytics_consents SET granted_at = now() - interval '95 days' WHERE user_id = $1", [mainStudent]);
    await db.query(
      `INSERT INTO meaningful_activity_days (user_id, active_on, role, grant_id)
       SELECT fixture.id, (now() AT TIME ZONE 'Asia/Kolkata')::date - fixture.days, fixture.role, c.grant_id
       FROM (VALUES ($1::bigint, 29, 'student'), ($1, 2, 'student'), ($2, 1, 'driver'),
                    ($3, 0, 'driver'), ($2, 91, 'driver')) AS fixture(id, days, role)
       JOIN analytics_consents c ON c.user_id = fixture.id`,
      [mainStudent, mainDriver, excluded]
    );
    const metrics = await platformAnalytics(db, analyticsRange({}), [excluded], true);
    expect(metrics).toMatchObject({
      engagement: {
        dailyActiveUsers: 1, weeklyActiveUsers: 2, monthlyActiveUsers: 2,
        weeklyActiveStudents: 1, firstObservedAccounts: 1
      }
    });
    await purgeExpired(db, 7);
    expect((await db.query(
      "SELECT 1 FROM meaningful_activity_days WHERE active_on < (now() AT TIME ZONE 'Asia/Kolkata')::date - 90"
    )).rowCount).toBe(0);
  });

  it('stores only allowlisted first-touch labels for accounts with active consent', async () => {
    const makeSession = (user: number) => createSession(db, user, 60_000, 'college');
    const student = await makeSession(mainStudent);
    const fixture = await makeSession(excluded);
    const tag = (session: typeof student, body: object) => fetch(base + '/api/analytics-campaign', {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: cookie(session.token), 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    expect((await tag(fixture, { source: 'x' })).status).toBe(403);
    expect((await tag(student, { source: 'x', referrer: 'private@analytics.test' })).status).toBe(400);
    expect((await tag(student, { source: 'x', medium: 'social', campaign: 'public-launch-2026-12' })).status).toBe(204);
    expect((await tag(student, { source: 'linkedin' })).status).toBe(204);
    expect((await db.query('SELECT source FROM analytics_campaign_attribution WHERE user_id = $1', [mainStudent])).rows)
      .toEqual([{ source: 'x' }]);
    expect(await platformAnalytics(db, analyticsRange({}), [excluded], true)).toMatchObject({
      engagement: { acquisition: [{ source: 'x', accounts: 1 }] }
    });
  });

  it('reports only exact-day returns from mature, distinct first-observed cohorts as of the selected end', async () => {
    await db.query('DELETE FROM meaningful_activity_days');
    await db.query(
      `INSERT INTO meaningful_activity_days (user_id, active_on, role, grant_id)
       SELECT fixture.user_id, (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - fixture.days_ago,
              fixture.role, consent.grant_id
       FROM (VALUES
         ($1::bigint, 31, 'student'), ($1, 30, 'student'), ($1, 30, 'driver'), ($1, 24, 'student'),
         ($1, 1, 'student'),
         ($2, 8, 'driver'), ($2, 0, 'driver'),
         ($3, 32, 'driver'), ($3, 31, 'driver'), ($3, 2, 'driver'),
         ($4, 40, 'driver'), ($4, 39, 'driver')
       ) AS fixture(user_id, days_ago, role) LEFT JOIN analytics_consents consent USING (user_id)`,
      [mainStudent, mainDriver, excluded, owner]
    );
    const dates = (await db.query<{ today: string; yesterday: string; from: string; later: string; oldEnd: string }>(
      `SELECT to_char(today, 'YYYY-MM-DD') AS today, to_char(today - 1, 'YYYY-MM-DD') AS yesterday,
              to_char(today - 40, 'YYYY-MM-DD') AS "from", to_char(today - 30, 'YYYY-MM-DD') AS later,
              to_char(today - 2, 'YYYY-MM-DD') AS "oldEnd"
       FROM (SELECT (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS today) AS dates`
    )).rows[0]!;
    const metrics = (start: string, end: string) =>
      platformAnalytics(db, { start, end, timezone: 'Asia/Kolkata' }, [excluded], true);
    expect(await metrics(dates.from, dates.today)).toMatchObject({
      engagement: {
        retention: { snapshotThrough: dates.yesterday, returns: [
          { day: 1, eligibleAccounts: 2, returnedAccounts: 1 },
          { day: 7, eligibleAccounts: 2, returnedAccounts: 1 },
          { day: 30, eligibleAccounts: 1, returnedAccounts: 1 }
        ] }
      }
    });
    expect(await metrics(dates.later, dates.today)).toMatchObject({
      engagement: { retention: { returns: [
        { day: 1, eligibleAccounts: 1, returnedAccounts: 0 },
        { day: 7, eligibleAccounts: 1, returnedAccounts: 0 },
        { day: 30, eligibleAccounts: 0, returnedAccounts: 0 }
      ] } }
    });
    expect(await metrics(dates.from, dates.oldEnd)).toMatchObject({
      engagement: { retention: { snapshotThrough: dates.oldEnd, returns: [
        { day: 1, eligibleAccounts: 2, returnedAccounts: 1 },
        { day: 7, eligibleAccounts: 1, returnedAccounts: 1 },
        { day: 30, eligibleAccounts: 0, returnedAccounts: 0 }
      ] } }
    });
  });

  it('measures signup cohorts only with same-day consent and a closed follow-up day', async () => {
    const day = "(now() AT TIME ZONE 'Asia/Kolkata')::date - 31";
    await db.query(`UPDATE users SET student_enrollment_method = 'self_declared',
      created_at = ((${day})::timestamp AT TIME ZONE 'Asia/Kolkata') WHERE id = $1`, [mainStudent]);
    await db.query("UPDATE analytics_consents SET granted_at = (SELECT created_at FROM users WHERE id = $1) + interval '1 hour' WHERE user_id = $1", [mainStudent]);
    const dates = await db.query<{ start: string; end: string }>(`SELECT to_char(${day}, 'YYYY-MM-DD') AS start,
      to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS end`);
    const range = analyticsRange(dates.rows[0]);
    const snapshot = () => platformAnalytics(db, range, [excluded], true);
    expect(await snapshot()).toMatchObject({ engagement: { signupCohort: {
      activationEligible: 1, activatedWithinSevenDays: 1,
      returns: [{ day: 1, eligibleAccounts: 1, returnedAccounts: 1 },
                { day: 7, eligibleAccounts: 1, returnedAccounts: 1 },
                { day: 30, eligibleAccounts: 1, returnedAccounts: 1 }]
    } } });
    await db.query("UPDATE analytics_consents SET granted_at = granted_at + interval '1 day' WHERE user_id = $1", [mainStudent]);
    expect(await snapshot()).toMatchObject({ engagement: { signupCohort: { activationEligible: 0 } } });
  });

  it('withdraws only the account’s grant and measurements, requiring CSRF', async () => {
    const session = await createSession(db, mainStudent, 60_000, 'college');
    const headers = { origin: ORIGIN, cookie: cookie(session.token) };
    expect((await fetch(base + '/api/analytics-consent', { method: 'DELETE', headers })).status).toBe(403);
    expect((await fetch(base + '/api/analytics-consent', { method: 'DELETE',
      headers: { ...headers, 'x-csrf-token': session.csrfToken }
    })).status).toBe(204);
    const config = { analyticsActivityEnabled: true, analyticsExcludedAccountIds: [excluded] };
    await observeMeaningfulActivity(db, config, { id: mainStudent, role: 'student' });
    expect((await db.query('SELECT 1 FROM meaningful_activity_days WHERE user_id = $1', [mainStudent])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM analytics_campaign_attribution WHERE user_id = $1', [mainStudent])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM analytics_consents WHERE user_id = $1', [mainDriver])).rowCount).toBe(1);
    await db.query("UPDATE analytics_eligibility SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [mainDriver]);
    await observeMeaningfulActivity(db, config, { id: mainDriver, role: 'driver' });
    expect((await db.query(`SELECT 1 FROM meaningful_activity_days WHERE user_id = $1
      AND active_on = (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND grant_id IS NOT NULL`, [mainDriver])).rowCount).toBe(1);
    expect(await platformAnalytics(db, analyticsRange({}), [excluded], true)).toMatchObject({
      engagement: { firstRecordedOn: null, dailyActiveUsers: null }
    });
  });

  it('returns the latest private, idempotent scheduled cutoff only to platform sessions', async () => {
    const scheduled = (sessionCookie?: string) => fetch(base + PATH + '/scheduled-report', {
      headers: sessionCookie ? { origin: ORIGIN, cookie: sessionCookie } : { origin: ORIGIN }
    });
    expect((await scheduled()).status).toBe(401);
    const college = cookie((await createSession(db, tenantAdmin, 60_000, 'college')).token);
    expect((await scheduled(college)).status).toBe(403);
    expect(await (await scheduled(platformCookie)).json()).toEqual({ status: 'pending' });
    await advanceFounderReportSchedule(db, new Date('2020-03-02T00:29:59Z'));
    const first = await scheduled(platformCookie);
    expect(first.headers.get('cache-control')).toContain('no-store');
    const before = await first.json();
    expect(before).toMatchObject({ status: 'available', snapshot: { range: { start: '2020-02-23', end: '2020-02-29' } } });
    await Promise.all([
      advanceFounderReportSchedule(db, new Date('2020-03-02T00:30:00Z')),
      advanceFounderReportSchedule(db, new Date('2020-03-02T00:30:00Z'))
    ]);
    const after = await (await scheduled(platformCookie)).json();
    expect(after).toMatchObject({ status: 'available', snapshot: { range: { start: '2020-02-24', end: '2020-03-01' } } });
    await advanceFounderReportSchedule(db, new Date('2020-03-02T00:29:59Z'));
    expect((await (await scheduled(platformCookie)).json()).scheduledAt).toBe(after.scheduledAt);
    expect(JSON.stringify(after)).not.toMatch(/hidden-|analytics\.test/);
  });

  it('enforces step-up and CSRF on durable exclusions, filters immediately, and audits without restoring purged history', async () => {
    const endpoint = base + PATH + '/exclusions';
    const recent = await createPlatformSession(db, owner, new Date());
    const stale = await createPlatformSession(db, owner, null);
    const college = await createSession(db, tenantAdmin, 60_000, 'college');
    const get = (token: string) => fetch(endpoint, { headers: { origin: ORIGIN, cookie: cookie(token) } });
    const put = (id: number, session: { token: string; csrfToken: string }, csrf = true) => fetch(endpoint + '/' + id, {
      method: 'PUT', headers: { origin: ORIGIN, cookie: cookie(session.token), 'content-type': 'application/json',
        ...(csrf ? { 'x-csrf-token': session.csrfToken } : {}) },
      body: JSON.stringify({ reason: 'smoke' })
    });
    const before = await (await call(RANGE, cookie(recent.token))).json();
    expect((await get(college.token)).status).toBe(403);
    expect((await put(mainDriver, recent, false)).status).toBe(403);
    const stepUp = await put(mainDriver, stale);
    expect(stepUp.status).toBe(403);
    expect((await stepUp.json()).error.code).toBe('REAUTH_REQUIRED');
    expect((await put(excluded, recent)).status).toBe(409);
    expect((await put(mainDriver, recent)).status).toBe(204);
    expect((await put(mainDriver, recent)).status).toBe(204);
    const settings = await get(recent.token);
    expect(settings.headers.get('cache-control')).toContain('no-store');
    const payload = await settings.json();
    expect(payload).toMatchObject({ configured: true, items: expect.arrayContaining([
      { accountId: excluded, reason: 'test', source: 'environment', updatedAt: null },
      { accountId: mainDriver, reason: 'smoke', source: 'policy', updatedAt: expect.any(String) }
    ]) });
    expect(JSON.stringify(payload)).not.toMatch(/hidden-|analytics\.test/);
    const filtered = await (await call(RANGE, cookie(recent.token))).json();
    expect(filtered.users.total).toBe(before.users.total - 1);
    expect(filtered.trips.started).toBe(0);
    expect((await db.query('SELECT 1 FROM analytics_consents WHERE user_id = $1', [mainDriver])).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM meaningful_activity_days WHERE user_id = $1', [mainDriver])).rowCount).toBe(0);
    expect((await fetch(endpoint + '/' + mainDriver, { method: 'DELETE', headers: {
      origin: ORIGIN, cookie: cookie(recent.token), 'x-csrf-token': recent.csrfToken
    } })).status).toBe(204);
    expect((await db.query('SELECT 1 FROM meaningful_activity_days WHERE user_id = $1', [mainDriver])).rowCount).toBe(0);
    // Assert the same server-side aggregate after the authenticated DELETE without exhausting the shared HTTP rate budget.
    const afterRemoval = await platformAnalytics(db, analyticsRange({ start: '2020-02-29', end: '2020-03-01' }), [excluded], true);
    expect(afterRemoval.users.total).toBe(filtered.users.total);
    expect(afterRemoval.trips.started).toBe(filtered.trips.started);
    expect((await db.query(`SELECT actor_account_id AS actor, previous_reason AS previous, new_reason AS next
      FROM analytics_exclusion_audit WHERE subject_account_id = $1 ORDER BY id`, [mainDriver])).rows)
      .toEqual([{ actor: owner, previous: null, next: 'smoke' }, { actor: owner, previous: 'smoke', next: null }]);
  });

  it('re-checks the platform grant before returning aggregates', async () => {
    await db.query('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1', [owner]);
    expect([401, 403]).toContain((await call(RANGE, platformCookie)).status);
  });
});
