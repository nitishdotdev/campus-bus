import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { signupCollege } from '../src/services/studentEnrollment.js';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { io, type Socket } from 'socket.io-client';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { testRuntime } from './runtimeRoles.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { createPlatformSession, createSession, SESSION_COOKIE, sha256 } from '../src/lib/sessions.js';
import { getBusLive } from '../src/services/live.js';
import { hashPassword } from '../src/lib/passwords.js';
import { createCollege, transitionCollege } from '../src/services/collegeLifecycle.js';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const proxyKey = randomBytes(32).toString('hex');
const releaseRevision = randomBytes(20).toString('hex');
const PASSWORD = 'correct-horse-1';
const PLATFORM_MFA_KEY_B64 = randomBytes(32).toString('base64');
const MINUTE = 60_000;

const OWNER = 'owner@platform.test';
const OPERATOR = 'operator@platform.test';
const COLLEAGUE = 'colleague@platform.test';
const OPS_ADMIN = 'ops-admin@platform.test';
const STUDENT = 'student@platform.test';
const DRIVER = 'driver@platform.test';
const NORTH_STUDENT = 'north-student@platform.test';
const NEW_ADMIN = 'new-admin@platform.test';

let config: Config;
let db: ReturnType<typeof createPool>;
let runtime: Awaited<ReturnType<typeof testRuntime>>;
let hub: LiveHub;
let server: Server;
let base: string;
let collegeIds = { existing: 0, north: 0, paused: 0, closed: 0 };

interface Res {
  status: number;
  body: any;
  cookie?: string;
  headers: Record<string, string>;
}

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; csrf?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  const r = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await r.text();
  const setCookie = r.headers.get('set-cookie');
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: r.status, body, cookie: setCookie ? setCookie.split(';')[0] : undefined, headers: Object.fromEntries(r.headers.entries()) };
}

interface Session {
  cookie: string;
  csrf: string;
}

/** An ordinary college sign-in, used to prove that a target's sessions are real and later revoked. */
async function collegeLogin(email: string, role: 'student' | 'driver' | 'admin', password = PASSWORD): Promise<Session> {
  const r = await call('POST', '/api/auth/login', { body: { email, password, role } });
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken };
}

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

const userIdOf = async (email: string) => (await sql<{ id: number }>('SELECT id FROM users WHERE email = $1', [email]))[0]!.id;

/**
 * A platform session with a chosen re-authentication time. Test shortcut only: the password and authenticator
 * steps are covered by the platform authentication suite. Here, `reauthAt` controls the step-up window.
 */
async function platformSession(email: string, reauthAt: Date | null = new Date()): Promise<Session> {
  const s = await createPlatformSession(db, await userIdOf(email), reauthAt);
  return { cookie: `${SESSION_COOKIE}=${s.token}`, csrf: s.csrfToken };
}

// Represents the already college-scoped session obtained after switching from a platform session.
async function ownerCollegeSession(): Promise<Session> {
  const s = await createSession(db, await userIdOf(OWNER), config.sessionTtlMs, 'college');
  return { cookie: `${SESSION_COOKIE}=${s.token}`, csrf: s.csrfToken };
}

const emailLinks = new Map<string, URL>();
const passwordAfterLink = 'chosen-after-link-123';
const mailKey = randomBytes(32).toString('base64');

function claimFor(email: string) {
  const link = emailLinks.get(email)!;
  expect(link.origin).toBe(ORIGIN);
  const fragment = new URLSearchParams(link.hash.slice(1));
  return { token: fragment.get('token')!, purpose: fragment.get('purpose')! };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);

  const actualFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (input !== 'https://api.resend.com/emails') return actualFetch(input, init);
    const email = JSON.parse(String(init?.body));
    emailLinks.set(email.to[0], new URL(email.text.match(/https?:[^\s]+/)[0]));
    return new Response(null, { status: 202 });
  });

  config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB,
    APP_ORIGINS: ORIGIN,
    API_PROXY_SECRET: proxyKey,
    ALLOW_SIMULATED_GPS: 'true',
    PLATFORM_MFA_KEY: PLATFORM_MFA_KEY_B64,
    ACCOUNT_MAIL_API_KEY: mailKey,
    ACCOUNT_MAIL_FROM: 'accounts@campusbus.test',
    ACCOUNT_MAIL_ORIGIN: ORIGIN
  });
  db = createPool(config);
  const httpServer = createServer();
  runtime = await testRuntime(db, TEST_DB);
  hub = attachRealtime(httpServer, { db: runtime.db, allowedOrigins: config.appOrigins });
  const app = createApp({
    config,
    db: runtime.db,
    hub,
    releaseRevision,
    limits: {
      loginFailuresPerAccount: 5,
      loginPerIp: 10_000,
      signupPerIp: 10_000,
      telemetryPerMinute: 100_000,
      apiPerMinuteIp: 1_000_000,
      apiPerMinuteAccount: 1_000_000,
      sessionIssuePerAccount: 1_000
    }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  // Fixtures. Every account keeps its college; the second college exists to test college filters and boundaries.
  const hash = await hashPassword(PASSWORD);
  const existing = (await sql<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'"))[0]!.id;
  const insert = (email: string, name: string, role: string, college: number) =>
    sql<{ id: number }>(
      'INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [email, name, role, hash, college]
    ).then((r) => r[0]!.id);
  const ownerId = await insert(OWNER, 'Platform Owner', 'admin', existing);
  const operatorId = await insert(OPERATOR, 'Second Operator', 'admin', existing);
  const colleagueId = await insert(COLLEAGUE, 'College Colleague', 'admin', existing);
  await insert(OPS_ADMIN, 'Ops Admin', 'admin', existing);
  await insert(STUDENT, 'Target Student', 'student', existing);
  const driverId = await insert(DRIVER, 'Target Driver', 'driver', existing);
  const north = await createCollege(db, { slug: 'north-campus', name: 'North Campus' }, ownerId);
  await runtime.provisionCollege(north.id);
  await insert(NORTH_STUDENT, 'North student', 'student', north.id);
  const paused = await createCollege(db, { slug: 'paused-campus', name: 'Paused Campus' }, ownerId);
  await transitionCollege(db, paused.id, 'suspend', ownerId, { reason: 'Test fixture' });
  const closed = await createCollege(db, { slug: 'closed-campus', name: 'Closed Campus' }, ownerId);
  await transitionCollege(db, closed.id, 'archive', ownerId, { reason: 'Test fixture', endActiveTrips: true, acknowledgeOpenIncidents: true });
  collegeIds = { existing, north: north.id, paused: paused.id, closed: closed.id };
  await sql('INSERT INTO platform_admins (user_id) VALUES ($1), ($2)', [ownerId, operatorId]);
  // An announcement the colleague created. It must survive suspension and reactivation.
  await sql("INSERT INTO announcements (title, body, created_by, college_id) VALUES ('Colleague notice', 'Historical', $1, $2)", [colleagueId, existing]);

  // A running trip for the driver, so the confirmation rule can be tested against a real active trip.
  const route = (await sql<{ id: number }>("INSERT INTO routes (code, name) VALUES ('T1', 'Trip route') RETURNING id"))[0]!.id;
  const bus = (await sql<{ id: number }>("INSERT INTO buses (code, capacity) VALUES ('TB1', 30) RETURNING id"))[0]!.id;
  await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [bus]);
  const assignment = (await sql<{ id: number }>('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3) RETURNING id', [driverId, bus, route]))[0]!.id;
  const trip = (await sql<{ id: number }>(
    "INSERT INTO trips (assignment_id, driver_id, bus_id, route_id, source, status) VALUES ($1, $2, $3, $4, 'simulated', 'active') RETURNING id",
    [assignment, driverId, bus, route]
  ))[0]!.id;
  await sql('UPDATE bus_live SET trip_id = $1, trip_active = true, route_id = $2 WHERE bus_id = $3', [trip, route, bus]);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await runtime.close();
  await db.end();
});

describe('operational surfaces after archival', () => {
  it('removes alerts and read IDs while archived, retaining actual reads and created-history on restore', async () => {
    const [admin, student, driver, operator] = await Promise.all([
      collegeLogin(OPS_ADMIN, 'admin'), collegeLogin(STUDENT, 'student'), collegeLogin(DRIVER, 'driver'), platformSession(OWNER)
    ]);
    const title = 'Archival visibility fixture';
    const created = await call('POST', '/api/admin/announcements', { ...admin, body: { title, body: 'Temporary service alert', severity: 'alert' } });
    expect(created.status).toBe(201);
    const id: number = created.body.announcement.id;
    const path = '/api/admin/announcements/' + id;
    const alerts = async () => (await call('GET', '/api/notifications', student)).body.items.map((item: { key: string }) => item.key);
    const reads = async (session: Session) => (await call('GET', '/api/announcement-reads', session)).body.ids;
    const mark = (session: Session) => call('PUT', '/api/announcement-reads', { ...session, body: { ids: [id] } });
    const report = async () => (await call('GET', '/api/admin/reports?days=7', admin)).body.announcements;
    const history = async () => (await call('GET', '/api/super-admin/announcements?filter=' + encodeURIComponent(title), operator)).body.items[0];

    expect(await alerts()).toContain('alert:' + id);
    expect((await mark(driver)).status).toBe(204);
    expect(await reads(driver)).toContain(id);
    const before = await report();
    expect((await call('DELETE', path, admin)).status).toBe(200);
    expect(await alerts()).not.toContain('alert:' + id);
    expect(await reads(driver)).not.toContain(id);
    expect((await mark(student)).status).toBe(204);
    expect(await reads(student)).not.toContain(id);
    expect(await report()).toEqual({ ...before, published: before.published - 1 });
    expect(await history()).toMatchObject({ id, published: false, archivedAt: expect.any(String) });
    expect(await call('PATCH', '/api/super-admin/announcements/' + id, { ...operator, body: { published: false } }))
      .toMatchObject({ status: 409, body: { error: { code: 'ARCHIVED' } } });

    expect((await call('POST', path + '/restore', admin)).status).toBe(200);
    expect(await reads(driver)).toContain(id);     // Pre-archive receipt was preserved.
    expect(await reads(student)).not.toContain(id); // A hidden notice was not marked as read.
    expect(await alerts()).toContain('alert:' + id);
    expect(await history()).toMatchObject({ id, published: true, archivedAt: null });
    expect(await report()).toEqual(before);
  });

  it('keeps platform fleet catalogs, dashboard totals and college inventory consistent through archive and restore', async () => {
    const admin = await collegeLogin(OPS_ADMIN, 'admin');
    const operator = await platformSession(OWNER);
    const college = collegeIds.existing;
    const created = await call('POST', '/api/admin/buses', { ...admin, body: { code: 'VIS-01', capacity: 24 } });
    expect(created.status).toBe(201);
    const id: number = created.body.bus.id;
    const inventory = async () => {
      const [catalog, fleet, overview, colleges, detail] = await Promise.all([
        'fleet/catalog', 'fleet', 'overview', 'colleges?limit=100', 'colleges/' + college
      ].map((route) => call('GET', '/api/super-admin/' + route, operator)));
      expect([catalog, fleet, overview, colleges, detail].map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      return {
        catalog: catalog.body.buses.some((b: { id: number }) => b.id === id),
        fleet: fleet.body.buses.some((b: { busId: number }) => b.busId === id),
        total: overview.body.counts.buses_total as number,
        active: overview.body.counts.buses_active as number,
        listCount: colleges.body.items.find((row: { id: number }) => row.id === college).busCount as number,
        detailCount: detail.body.counts.buses as number
      };
    };
    const before = await inventory();
    expect(before).toMatchObject({ catalog: true, fleet: true });
    const path = '/api/admin/buses/' + id;
    expect((await call('DELETE', path, admin)).status).toBe(200);
    expect(await inventory()).toEqual({
      catalog: false, fleet: false, total: before.total - 1, active: before.active - 1,
      listCount: before.listCount - 1, detailCount: before.detailCount - 1
    });
    expect((await call('POST', path + '/restore', admin)).status).toBe(200);
    expect(await inventory()).toEqual(before);
  });
});

describe('platform account administration: access and directory', () => {
  it('keeps the directory and every change closed to college sessions, students and anonymous callers', async () => {
    const ops = await collegeLogin(OPS_ADMIN, 'admin');
    expect((await call('GET', '/api/super-admin/users', { cookie: ops.cookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
    const write = await call('POST', '/api/super-admin/users/admins', {
      cookie: ops.cookie,
      csrf: ops.csrf,
      body: { collegeId: collegeIds.existing, email: 'x@platform.test', fullName: 'X' }
    });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('FORBIDDEN_SCOPE');
    const ownId = await userIdOf(OPS_ADMIN);
    for (const path of ['/api/super-admin/sessions/revoke-all', `/api/super-admin/users/${ownId}/sessions/revoke`]) {
      expect(await call('POST', path, { ...ops, body: {} }))
        .toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN_SCOPE' } } });
    }
    expect((await call('GET', '/api/auth/me', { cookie: ops.cookie })).status).toBe(200);


    const student = await collegeLogin(STUDENT, 'student');
    expect((await call('GET', '/api/super-admin/users', { cookie: student.cookie })).status).toBe(403);
    expect((await call('GET', '/api/super-admin/users')).status).toBe(401);
  });

  it('lists accounts across colleges with role, college, platform and search filters', async () => {
    const s = await platformSession(OWNER);
    const all = await call('GET', '/api/super-admin/users?limit=100', { cookie: s.cookie });
    expect(all.status).toBe(200);
    const emails = all.body.items.map((i: { email: string }) => i.email);
    expect(emails).toEqual(expect.arrayContaining([OWNER, OPERATOR, COLLEAGUE, STUDENT, DRIVER, NORTH_STUDENT]));
    expect(all.body.items[0]).not.toHaveProperty('passwordHash');
    expect(all.body.items[0]).not.toHaveProperty('password_hash');

    const admins = await call('GET', '/api/super-admin/users?role=admin&limit=100', { cookie: s.cookie });
    expect(admins.body.items.every((i: { role: string }) => i.role === 'admin')).toBe(true);
    expect(admins.body.items.map((i: { email: string }) => i.email)).toEqual(expect.arrayContaining([OWNER, COLLEAGUE]));

    const north = await call('GET', `/api/super-admin/users?collegeId=${collegeIds.north}&limit=100`, { cookie: s.cookie });
    expect(north.body.items.map((i: { email: string }) => i.email)).toEqual([NORTH_STUDENT]);
    expect(north.body.items[0].college).toMatchObject({ id: collegeIds.north, slug: 'north-campus' });

    const granted = await call('GET', '/api/super-admin/users?platform=granted&limit=100', { cookie: s.cookie });
    expect(granted.body.items.map((i: { email: string }) => i.email).sort()).toEqual([OPERATOR, OWNER].sort());
    expect(granted.body.items.every((i: { platformAccess: boolean }) => i.platformAccess === true)).toBe(true);

    const search = await call('GET', '/api/super-admin/users?q=north', { cookie: s.cookie });
    expect(search.body.items.map((i: { email: string }) => i.email)).toEqual([NORTH_STUDENT]);
    // LIKE wildcards are matched literally, so a lone percent sign matches nothing.
    const wildcard = await call('GET', '/api/super-admin/users?q=%25', { cookie: s.cookie });
    expect(wildcard.body.items).toHaveLength(0);

    const page1 = await call('GET', '/api/super-admin/users?limit=2&offset=0', { cookie: s.cookie });
    const page2 = await call('GET', '/api/super-admin/users?limit=2&offset=2', { cookie: s.cookie });
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.total).toBe(all.body.total);
    expect(page1.body.items[0].id).not.toBe(page2.body.items[0].id);

    expect((await call('GET', '/api/super-admin/users?role=owner', { cookie: s.cookie })).status).toBe(400);
  });

  it('returns account detail with college, platform and MFA state, and no secret material', async () => {
    const s = await platformSession(OWNER);
    const id = await userIdOf(STUDENT);
    const r = await call('GET', `/api/super-admin/users/${id}`, { cookie: s.cookie });
    expect(r.status).toBe(200);
    expect(r.body.account).toMatchObject({ email: STUDENT, role: 'student', status: 'active' });
    expect(r.body.account.college.slug).toBe('existing-campus');
    expect(r.body.platform).toEqual({ granted: false, grantedAt: null, mfaEnrolled: false });
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/password_hash|passwordHash|secret|recovery|totp/i);
    expect((await call('GET', '/api/super-admin/users/999999', { cookie: s.cookie })).status).toBe(404);
  });
});

describe('platform account administration: administrator creation and college assignment', () => {
  it('requires recent password and authenticator confirmation to create an administrator', async () => {
    const stale = await platformSession(OWNER, new Date(Date.now() - 6 * MINUTE));
    const r = await call('POST', '/api/super-admin/users/admins', {
      cookie: stale.cookie,
      csrf: stale.csrf,
      body: { collegeId: collegeIds.existing, email: NEW_ADMIN, fullName: 'New Admin' }
    });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('REAUTH_REQUIRED');
    expect(await sql('SELECT 1 FROM users WHERE email = $1', [NEW_ADMIN])).toHaveLength(0);
  });

  it('creates a college administrator with a private setup link and no platform access', async () => {
    const s = await platformSession(OWNER);
    const r = await call('POST', '/api/super-admin/users/admins', {
      cookie: s.cookie,
      csrf: s.csrf,
      body: { collegeId: collegeIds.existing, email: NEW_ADMIN, fullName: 'New Admin' }
    });
    expect(r.status).toBe(201);
    expect(r.headers['cache-control']).toMatch(/no-store/);
    const claim = claimFor(NEW_ADMIN);
    expect(claim.purpose).toBe('setup');
    expect(claim.token).toHaveLength(43);
    expect(r.body).toEqual({ user: expect.objectContaining({ email: NEW_ADMIN, role: 'admin', collegeId: collegeIds.existing }), emailSent: true });
    const newId = await userIdOf(NEW_ADMIN);
    expect((await sql('SELECT password_setup_pending, password_hash FROM users WHERE id = $1', [newId]))[0])
      .toMatchObject({ password_setup_pending: true, password_hash: expect.not.stringContaining(claim.token) });
    expect((await sql('SELECT token_hash FROM account_password_links WHERE user_id = $1', [newId]))[0])
      .toEqual({ token_hash: sha256(claim.token) });
    expect(await sql('SELECT 1 FROM platform_admins WHERE user_id = $1', [newId])).toHaveLength(0);

    const [audit] = await sql<{ college_id: number | null; meta: { collegeId: number } }>(
      "SELECT college_id, meta FROM audit_events WHERE action = 'platform.admin_created' ORDER BY id DESC LIMIT 1"
    );
    expect(audit!.college_id).toBeNull();
    expect(audit!.meta.collegeId).toBe(collegeIds.existing);
  });

  it('lets only one concurrent request spend the setup link and enables sign-in', async () => {
    const claim = claimFor(NEW_ADMIN);
    const attempt = () => call('POST', '/api/auth/account-link', { body: { ...claim, newPassword: passwordAfterLink } });
    const results = await Promise.all([attempt(), attempt()]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    const s = await collegeLogin(NEW_ADMIN, 'admin', passwordAfterLink);
    expect((await call('GET', '/api/admin/stats', s)).status).toBe(200);
    expect((await sql('SELECT recovery_email_verified_address FROM users WHERE email = $1', [NEW_ADMIN]))[0])
      .toEqual({ recovery_email_verified_address: NEW_ADMIN });
  });

  it('refuses unknown fields, duplicate emails, unknown colleges and colleges that are not active', async () => {
    const s = await platformSession(OWNER);
    const attempt = (body: Record<string, unknown>) => call('POST', '/api/super-admin/users/admins', { cookie: s.cookie, csrf: s.csrf, body });
    const base = { collegeId: collegeIds.existing, email: 'extra@platform.test', fullName: 'Extra' };

    // Privilege is never taken from the body: role, platform access and scope are unknown keys.
    expect((await attempt({ ...base, role: 'admin' })).body.error.code).toBe('VALIDATION_FAILED');
    expect((await attempt({ ...base, platformAccess: true })).body.error.code).toBe('VALIDATION_FAILED');
    expect((await attempt({ ...base, scope: 'platform' })).body.error.code).toBe('VALIDATION_FAILED');

    expect((await attempt({ ...base, email: NEW_ADMIN })).body.error.code).toBe('EMAIL_TAKEN');
    expect((await attempt({ ...base, collegeId: 999999 })).status).toBe(404);
    expect((await attempt({ ...base, collegeId: collegeIds.paused })).body.error.code).toBe('COLLEGE_NOT_ACTIVE');
    expect((await attempt({ ...base, collegeId: collegeIds.closed })).body.error.code).toBe('COLLEGE_NOT_ACTIVE');
    expect(await sql("SELECT 1 FROM users WHERE email = 'extra@platform.test'")).toHaveLength(0);
  });
});

describe('platform account administration: suspension, reactivation and owner protection', () => {
  it('requires a reason and refuses to suspend the operator\'s own account or another platform owner', async () => {
    const owner = await platformSession(OWNER);
    const studentId = await userIdOf(STUDENT);
    const ownerId = await userIdOf(OWNER);

    expect((await call('POST', `/api/super-admin/users/${studentId}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'disabled' } })).body.error.code)
      .toBe('REASON_REQUIRED');
    expect((await call('POST', `/api/super-admin/users/${ownerId}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'disabled', reason: 'Self-test' } })).body.error.code)
      .toBe('CANNOT_SUSPEND_SELF');

    // A second operator cannot suspend, reset the password of, or revoke every session of the owner.
    const operator = await platformSession(OPERATOR);
    const protectedSuspend = await call('POST', `/api/super-admin/users/${ownerId}/status`, {
      cookie: operator.cookie,
      csrf: operator.csrf,
      body: { status: 'disabled', reason: 'Protection test' }
    });
    expect(protectedSuspend.status).toBe(409);
    expect(protectedSuspend.body.error.code).toBe('PLATFORM_ADMIN_PROTECTED');
    const protectedReset = await call('POST', `/api/super-admin/users/${ownerId}/password-reset`, {
      cookie: operator.cookie,
      csrf: operator.csrf,
      body: { reason: 'Protection test' }
    });
    expect(protectedReset.body.error.code).toBe('PLATFORM_ADMIN_PROTECTED');
    expect((await sql<{ status: string }>('SELECT status FROM users WHERE id = $1', [ownerId]))[0]!.status).toBe('active');

    // The owner cannot reset their own password or revoke their own sessions from this interface.
    expect((await call('POST', `/api/super-admin/users/${ownerId}/password-reset`, { cookie: owner.cookie, csrf: owner.csrf, body: { reason: 'Self reset' } })).body.error.code)
      .toBe('CANNOT_RESET_SELF');
    expect((await call('POST', `/api/super-admin/users/${ownerId}/sessions/revoke`, { cookie: owner.cookie, csrf: owner.csrf, body: {} })).body.error.code)
      .toBe('CANNOT_REVOKE_SELF');
  });

  it('suspends a student, revokes their sessions, blocks sign-in and records the suspension', async () => {
    const student = await collegeLogin(STUDENT, 'student');
    const owner = await platformSession(OWNER);
    const id = await userIdOf(STUDENT);
    const r = await call('POST', `/api/super-admin/users/${id}/status`, {
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { status: 'disabled', reason: 'Repeated misuse of the bus app' }
    });
    expect(r.status).toBe(200);
    expect(r.body.account.status).toBe('disabled');
    expect(r.body.effects.revokedSessions).toBeGreaterThanOrEqual(1);

    expect((await call('GET', '/api/auth/me', { cookie: student.cookie })).status).toBe(401);
    const login = await call('POST', '/api/auth/login', { body: { email: STUDENT, password: PASSWORD, role: 'student' } });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe('ACCOUNT_DISABLED');

    const [audit] = await sql<{ college_id: number | null; meta: Record<string, unknown> }>(
      "SELECT college_id, meta FROM audit_events WHERE action = 'platform.user_suspended' AND entity_id = $1 ORDER BY id DESC LIMIT 1",
      [String(id)]
    );
    expect(audit!.college_id).toBeNull();
    expect(audit!.meta).toMatchObject({ reason: 'Repeated misuse of the bus app', from: 'active', to: 'disabled', collegeId: collegeIds.existing });

    expect((await call('POST', `/api/super-admin/users/${id}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'disabled', reason: 'Again' } })).body.error.code)
      .toBe('INVALID_TRANSITION');
  });

  it('reactivation restores only the status: earlier sessions stay revoked', async () => {
    const owner = await platformSession(OWNER);
    const id = await userIdOf(STUDENT);
    const r = await call('POST', `/api/super-admin/users/${id}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'active' } });
    expect(r.status).toBe(200);
    expect(r.body.account.status).toBe('active');
    expect(r.body.effects.revokedSessions).toBe(0);
    const again = await collegeLogin(STUDENT, 'student');
    expect((await call('GET', '/api/auth/me', { cookie: again.cookie })).status).toBe(200);
  });

  it('suspending a college administrator keeps their historical records unchanged', async () => {
    const owner = await platformSession(OWNER);
    const id = await userIdOf(COLLEAGUE);
    const before = await sql('SELECT id, created_by, college_id FROM announcements WHERE created_by = $1', [id]);
    expect(before).toHaveLength(1);
    await call('POST', `/api/super-admin/users/${id}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'disabled', reason: 'Routine review' } });
    await call('POST', `/api/super-admin/users/${id}/status`, { cookie: owner.cookie, csrf: owner.csrf, body: { status: 'active' } });
    expect(await sql('SELECT id, created_by, college_id FROM announcements WHERE created_by = $1', [id])).toEqual(before);
  });

  it('a running trip needs confirmation, then ends as administrative with the driver notified and the assignment released', async () => {
    const owner = await platformSession(OWNER);
    const driverId = await userIdOf(DRIVER);
    const refused = await call('POST', `/api/super-admin/users/${driverId}/status`, {
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { status: 'disabled', reason: 'Vehicle reassigned' }
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ACTIVE_TRIPS');
    expect((await sql<{ status: string }>('SELECT status FROM users WHERE id = $1', [driverId]))[0]!.status).toBe('active');

    const done = await call('POST', `/api/super-admin/users/${driverId}/status`, {
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { status: 'disabled', reason: 'Vehicle reassigned', endActiveTrips: true }
    });
    expect(done.status).toBe(200);
    expect(done.body.effects).toMatchObject({ endedTrips: 1, releasedAssignments: 1 });
    const [trip] = await sql<{ status: string; end_reason: string }>('SELECT status, end_reason FROM trips WHERE driver_id = $1', [driverId]);
    expect(trip).toMatchObject({ status: 'ended', end_reason: 'administrative' });
    expect(await sql('SELECT 1 FROM assignments WHERE driver_id = $1 AND active', [driverId])).toHaveLength(0);
    expect(await sql("SELECT 1 FROM driver_notifications WHERE driver_id = $1 AND kind = 'revoked'", [driverId])).toHaveLength(1);
  });
});

describe('platform account administration: password reset and session revocation', () => {
  it('requires a verified email, rejects expired links, and revokes sessions only when the link is consumed', async () => {
    const studentId = await userIdOf(STUDENT);
    const before = await collegeLogin(STUDENT, 'student');
    const owner = await platformSession(OWNER);
    const path = `/api/super-admin/users/${studentId}/password-reset`;
    const request = () => call('POST', path, { ...owner, body: { reason: 'Locked out at the front desk' } });
    expect((await call('POST', path, { ...owner, body: {} })).status).toBe(400);
    expect((await request()).body.error.code).toBe('RECOVERY_EMAIL_NOT_VERIFIED');

    const verification = await call('POST', '/api/auth/recovery-email', { ...before, body: { currentPassword: PASSWORD } });
    expect(verification.body).toEqual({ alreadyVerified: false });
    expect((await call('POST', '/api/auth/account-link', { body: claimFor(STUDENT) })).status).toBe(204);
    const issued = await request();
    expect(issued.status).toBe(200);
    expect(issued.headers['cache-control']).toMatch(/no-store/);
    expect(issued.body).toEqual({ emailSent: true });
    const expired = claimFor(STUDENT);
    await sql("UPDATE account_password_links SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256(expired.token)]);
    const redeem = (claim: ReturnType<typeof claimFor>) => call('POST', '/api/auth/account-link', {
      body: { ...claim, newPassword: passwordAfterLink }
    });
    expect((await redeem(expired)).body.error.code).toBe('INVALID_ACCOUNT_LINK');
    expect((await call('GET', '/api/auth/me', before)).status).toBe(200);

    expect((await request()).status).toBe(200);
    const claim = claimFor(STUDENT);
    expect((await redeem(claim)).status).toBe(204);
    expect((await redeem(claim)).status).toBe(400);
    expect((await call('GET', '/api/auth/me', before)).status).toBe(401);
    await collegeLogin(STUDENT, 'student', passwordAfterLink);

    const rows = await sql<{ meta: Record<string, unknown> }>(
      "SELECT meta FROM audit_events WHERE action = 'platform.password_link_requested' AND entity_id = $1", [String(studentId)]);
    expect(rows[0]!.meta).toMatchObject({ reason: 'Locked out at the front desk', collegeId: collegeIds.existing });
    expect(JSON.stringify(rows)).not.toContain(claim.token);
  });

  it('revokes every session of another account in one step and reports the count', async () => {
    const north = await call('POST', '/api/auth/login', { body: { email: NORTH_STUDENT, password: PASSWORD, role: 'student' } });
    const second = await call('POST', '/api/auth/login', { body: { email: NORTH_STUDENT, password: PASSWORD, role: 'student' } });
    const owner = await platformSession(OWNER);
    const id = await userIdOf(NORTH_STUDENT);
    const r = await call('POST', `/api/super-admin/users/${id}/sessions/revoke`, {
      cookie: owner.cookie,
      csrf: owner.csrf,
      body: { reason: 'Shared device report' }
    });
    expect(r.status).toBe(200);
    expect(r.body.revokedSessions).toBeGreaterThanOrEqual(2);
    expect((await call('GET', '/api/auth/me', { cookie: north.cookie })).status).toBe(401);
    expect((await call('GET', '/api/auth/me', { cookie: second.cookie })).status).toBe(401);
  });
});

describe('platform account administration: recent authentication and isolation', () => {
  it('requires recent authentication for every account change, not only creation', async () => {
    const stale = await platformSession(OWNER, new Date(Date.now() - 6 * MINUTE));
    const id = await userIdOf(STUDENT);
    const attempts = [
      { path: `/api/super-admin/users/${id}/status`, body: { status: 'disabled', reason: 'Stale test' } },
      { path: `/api/super-admin/users/${id}/password-reset`, body: { reason: 'Stale test' } },
      { path: `/api/super-admin/users/${id}/sessions/revoke`, body: {} }
    ];
    for (const attempt of attempts) {
      const r = await call('POST', attempt.path, { cookie: stale.cookie, csrf: stale.csrf, body: attempt.body });
      expect(r.status, attempt.path).toBe(403);
      expect(r.body.error.code, attempt.path).toBe('REAUTH_REQUIRED');
    }
    // The target is untouched by refused attempts.
    expect((await sql<{ status: string }>('SELECT status FROM users WHERE id = $1', [id]))[0]!.status).toBe('active');
  });

  it('an operator\'s sessions do not reach tenant data, and a college session cannot act from the platform', async () => {
    const college = await collegeLogin(COLLEAGUE, 'admin');
    expect((await call('GET', '/api/super-admin/users', { cookie: college.cookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
    // A platform session is refused by the college routes.
    const owner = await platformSession(OWNER);
    expect((await call('GET', '/api/admin/users', { cookie: owner.cookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
  });

  it('keeps every platform action in the audit log with no college, and no issued password in any history row', async () => {
    const id = await userIdOf(STUDENT);
    const owner = await platformSession(OWNER);
    const detail = await call('GET', `/api/super-admin/users/${id}`, { cookie: owner.cookie });
    const actions = detail.body.activity.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['platform.user_suspended', 'platform.user_reactivated', 'platform.password_link_requested']));

    const platformRows = await sql<{ college_id: number | null; meta: unknown; action: string }>(
      "SELECT college_id, meta, action FROM audit_events WHERE action LIKE 'platform.%' AND action IN ('platform.admin_created', 'platform.user_suspended', 'platform.user_reactivated', 'platform.password_link_requested', 'platform.user_sessions_revoked')"
    );
    expect(platformRows.length).toBeGreaterThanOrEqual(5);
    expect(platformRows.every((r) => r.college_id === null)).toBe(true);

    const everything = JSON.stringify(await sql('SELECT meta::text AS m FROM audit_events'));
    for (const [, link] of emailLinks) expect(everything).not.toContain(new URLSearchParams(link.hash.slice(1)).get('token')!);
    expect(everything).not.toMatch(/password_hash|enrollment|recovery_code/i);
  });
});

describe('platform fleet authorization and realtime', () => {
  const path = '/api/super-admin';
  const sessionHash = (session: Session) => sha256(session.cookie.slice(SESSION_COOKIE.length + 1));

  async function openSocket(ticket: string): Promise<Socket> {
    const socket = io(base, {
      auth: { ticket }, transports: ['websocket'], extraHeaders: { origin: ORIGIN },
      forceNew: true, reconnection: false, timeout: 1500
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    } catch (err) {
      socket.close();
      throw err;
    }
  }

  function subscribe(socket: Socket) {
    return socket.timeout(2000).emitWithAck('platform:fleet:subscribe', {});
  }

  it('creates a fresh student membership and preserves the original campus favorites', async () => {
    const email = 'moving-student@platform.test';
    const [{ id }] = await sql(
      "INSERT INTO users (email, recovery_email_verified_address, full_name, role, password_hash) VALUES ($1, $1, 'Moving student', 'student', $2) RETURNING id",
      [email, await hashPassword(PASSWORD)]);
    await sql("INSERT INTO saved_routes(user_id, route_id) SELECT $1, id FROM routes WHERE code='T1'", [id]);
    const owner = await platformSession(OWNER);
    const student = await collegeLogin(email, 'student');
    const body = { email, collegeId: collegeIds.north, reason: 'Confirmed campus change' };
    const url = path + '/users/' + id + '/transfer';
    expect((await call('POST', url, { ...owner, body: { ...body, role: 'admin' } })).status).toBe(400);
    const result = await call('POST', url, { ...owner, body });
    expect(result.status).toBe(201);
    expect((await call('GET', '/api/auth/me', student)).status).toBe(401);
    const next = await collegeLogin(email, 'student');
    expect((await call('GET', '/api/auth/me', next)).body.user.id).toBe(result.body.userId);
    expect(await sql('SELECT user_id FROM saved_routes WHERE user_id IN ($1, $2)', [id, result.body.userId])).toEqual([{ user_id: id }]);
    expect((await call('GET', path + '/users?q=' + email, owner)).body.items.map((user: { id: number }) => user.id))
      .toEqual([result.body.userId]);
  });

  it('transfers a verified driver exactly once, retaining history and revoking all old access', async () => {
    const email = 'moving-driver@platform.test';
    const [{ id }] = await sql(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, 'Moving driver', 'driver', $2) RETURNING id",
      [email, await hashPassword(PASSWORD)]);
    const [{ id: bus }] = await sql("INSERT INTO buses(code, capacity) VALUES ('M-1', 40) RETURNING id");
    const [{ id: route }] = await sql("INSERT INTO routes(code,name) VALUES ('M-1','Move') RETURNING id");
    const [{ id: assignment }] = await sql('INSERT INTO assignments(driver_id,bus_id,route_id) VALUES ($1,$2,$3) RETURNING id', [id, bus, route]);
    const [{ id: trip }] = await sql(
      "INSERT INTO trips(assignment_id, driver_id,bus_id,route_id,source,status) VALUES ($1,$2,$3,$4,'simulated','active') RETURNING id",
      [assignment, id, bus, route]);
    await sql('INSERT INTO bus_live(bus_id,route_id,trip_id,trip_active) VALUES ($1,$2,$3,true)', [bus, route, trip]);
    const owner = await platformSession(OWNER);
    const driver = await collegeLogin(email, 'driver');
    const endpoint = path + '/users/' + id + '/transfer';
    const body = { email, collegeId: collegeIds.north, reason: 'Confirmed new campus', endActiveTrips: true };
    const transfer = (overrides = {}) => call('POST', endpoint, { ...owner, body: { ...body, ...overrides } });
    expect((await call('POST', endpoint, { ...driver, body })).status).toBe(403);
    expect((await call('POST', endpoint, { ...await platformSession(OWNER, null), body })).status).toBe(403);
    expect((await transfer()).body.error.code).toBe('VERIFICATION_REQUIRED');
    await sql('UPDATE users SET recovery_email_verified_address=email WHERE id=$1', [id]);
    expect((await transfer({ email: STUDENT })).body.error.code).toBe('VERIFICATION_REQUIRED');
    expect((await transfer({ collegeId: collegeIds.paused })).body.error.code).toBe('COLLEGE_NOT_ACTIVE');
    expect((await transfer({ endActiveTrips: false })).body.error.code).toBe('ACTIVE_TRIPS');
    const socket = await openSocket((await call('POST', '/api/auth/socket-ticket', driver)).body.ticket);
    try {
      const disconnected = new Promise(resolve => socket.once('disconnect', resolve));
      const results = await Promise.all([transfer(), transfer()]);
      expect(results.map(r => r.status).sort()).toEqual([201, 404]);
      const result = results.find(r => r.status === 201)!.body;
      expect(result).toMatchObject({ endedTrips: 1, releasedAssignments: 1, revokedSessions: 1 });
      await disconnected;
      expect((await call('GET', '/api/auth/me', driver)).status).toBe(401);
      expect((await call('POST', path + '/users/' + id + '/status', { ...owner, body: { status: 'active' } })).status).toBe(404);
      expect(await sql('SELECT status, driver_id, end_reason FROM trips WHERE id=$1', [trip]))
        .toEqual([{ status: 'ended', driver_id: id, end_reason: 'administrative' }]);
      expect(await sql('SELECT trip_active, route_id FROM bus_live WHERE bus_id=$1', [bus]))
        .toEqual([{ trip_active: false, route_id: null }]);
      expect(await sql('SELECT id, identity_root_id, college_id FROM users WHERE email=$1', [email]))
        .toEqual([{ id: result.userId, identity_root_id: id, college_id: collegeIds.north }]);
      expect(await sql("SELECT id FROM audit_events WHERE action LIKE 'platform.membership_%' AND meta->>'previousUserId'=$1", [String(id)])).toHaveLength(2);
      const next = await collegeLogin(email, 'driver');
      expect((await call('GET', '/api/auth/me', next)).body.user.id).toBe(result.userId);
      const back = await call('POST', path + '/users/' + result.userId + '/transfer', { ...owner, body: { ...body, collegeId: collegeIds.existing } });
      expect(back.status).toBe(201);
      expect(back.body.userId).not.toBe(id);
      expect(await sql('SELECT identity_root_id FROM users WHERE email=$1', [email])).toEqual([{ identity_root_id: id }]);
      expect(await sql('SELECT id FROM assignments WHERE driver_id=$1', [back.body.userId])).toEqual([]);
    } finally {
      socket.close();
    }
  });

  it('excludes idle platform sessions from the account directory and detail counts', async () => {
    const owner = await platformSession(OWNER);
    const idle = await platformSession(OPERATOR);
    const operatorId = await userIdOf(OPERATOR);
    const pathForOperator = `/api/super-admin/users/${operatorId}`;
    const before = await call('GET', pathForOperator, owner);
    expect(before.status).toBe(200);
    await sql("UPDATE sessions SET last_active_at = now() - interval '16 minutes' WHERE token_hash = $1", [sessionHash(idle)]);
    const after = await call('GET', pathForOperator, owner);
    expect(after.body.sessions.platformSessions).toBe(before.body.sessions.platformSessions - 1);
    const directory = await call('GET', `/api/super-admin/users?q=${OPERATOR}`, owner);
    expect(directory.body.items[0].openSessions).toBe(after.body.sessions.platformSessions + after.body.sessions.collegeSessions);
  });

  it('includes registered buses without a live row and rejects college access to the platform room', async () => {
    const owner = await platformSession(OWNER);
    const ordinary = await ownerCollegeSession();
    await sql("INSERT INTO buses (code, capacity, college_id) VALUES ('N-UNTRACKED', 55, $1)", [collegeIds.north]);
    expect((await call('GET', path + '/fleet', ordinary)).status).toBe(403);
    expect((await call('POST', path + '/socket-ticket', ordinary)).status).toBe(403);
    expect((await call('POST', '/api/auth/socket-ticket', owner)).status).toBe(403);
    const { body } = await call('GET', path + '/fleet', owner);
    expect(body.buses).toEqual(expect.arrayContaining([
      expect.objectContaining({ busCode: 'TB1' }),
      expect.objectContaining({ busCode: 'N-UNTRACKED', capacity: 55, position: null, tripActive: false })
    ]));
    const result = await call('GET', path + '/fleet/catalog', owner);
    expect(result.body.colleges).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'archived' }), expect.objectContaining({ status: 'suspended' })
    ]));
    const ticket = (await call('POST', '/api/auth/socket-ticket', ordinary)).body.ticket;
    const socket = await openSocket(ticket);
    try {
      await expect(subscribe(socket)).resolves.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    } finally {
      socket.close();
    }
  });

  it('accepts the one-use platform ticket, publishes bus updates, and never advances inactivity', async () => {
    const owner = await platformSession(OWNER);
    const hash = sessionHash(owner);
    const [before] = await sql("UPDATE sessions SET last_active_at = now() - interval '2 minutes' WHERE token_hash = $1 RETURNING last_active_at", [hash]);
    const ticket = (await call('POST', path + '/socket-ticket', owner)).body.ticket;
    const socket = await openSocket(ticket);
    try {
      await expect(openSocket(ticket)).rejects.toThrow('UNAUTHENTICATED');
      await expect(subscribe(socket)).resolves.toMatchObject({ ok: true });
      const [bus] = await sql("SELECT id FROM buses WHERE code = 'TB1'");
      const live = (await getBusLive(db, bus.id))!;
      const update = new Promise((resolve) => socket.once('bus:update', resolve));
      hub.publishBus(live, collegeIds.existing);
      await expect(update).resolves.toMatchObject({ busId: bus.id, version: live.version });
      const [after] = await sql('SELECT last_active_at FROM sessions WHERE token_hash = $1', [hash]);
      expect(after.last_active_at).toEqual(before.last_active_at);
    } finally {
      socket.close();
    }
  });

  it('invalidates announcements across the four authorized roles and keeps another college out', async () => {
    const password = (await sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE email = $1', [NORTH_STUDENT]))[0]!.password_hash;
    await sql("INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('rt-driver@platform.test', 'Realtime Driver', 'driver', $1, $2)",
      [password, collegeIds.existing]);
    const owner = await platformSession(OWNER);
    const targets = [
      await collegeLogin(STUDENT, 'student', passwordAfterLink),
      await collegeLogin('rt-driver@platform.test', 'driver'),
      await collegeLogin(NEW_ADMIN, 'admin', passwordAfterLink)
    ];
    const outsider = await collegeLogin(NORTH_STUDENT, 'student');
    const sockets: Socket[] = [];
    async function connect(session: Session, platform = false) {
      const response = await call('POST', (platform ? path : '/api/auth') + '/socket-ticket', session);
      expect(response.status).toBe(201);
      const socket = await openSocket(response.body.ticket);
      sockets.push(socket);
      return socket;
    }
    try {
      const platform = await connect(owner, true);
      const collegeSockets = await Promise.all(targets.map((session) => connect(session)));
      const other = await connect(outsider);
      await expect(platform.timeout(2000).emitWithAck('platform:operations:subscribe', {})).resolves.toEqual({ ok: true });
      await expect(other.timeout(2000).emitWithAck('platform:operations:subscribe', {})).resolves.toEqual({ ok: false });
      const received = [platform, ...collegeSockets].map((socket) =>
        new Promise((resolve) => socket.once('operations:changed', resolve)));
      const outsideEvents: unknown[] = [];
      other.on('operations:changed', (change) => outsideEvents.push(change));
      const response = await call('POST', path + '/announcements', { ...owner, body: {
        collegeIds: [collegeIds.existing], title: 'Live invalidation test', body: 'Departure changed.', severity: 'info'
      } });
      expect(response.status).toBe(201);
      await expect(Promise.all(received)).resolves.toEqual(Array(4).fill('announcements'));
      expect(outsideEvents).toEqual([]);
    } finally {
      for (const socket of sockets) socket.close();
    }
  });

  it.each(['idle', 'absolute', 'revoked grant', 'disabled account'])('disconnects an existing platform socket after %s', async (reason) => {
    const owner = await platformSession(OWNER);
    const hash = sessionHash(owner);
    const ticket = (await call('POST', path + '/socket-ticket', owner)).body.ticket;
    const socket = await openSocket(ticket);
    const ownerId = await userIdOf(OWNER);
    try {
      await expect(subscribe(socket)).resolves.toMatchObject({ ok: true });
      const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
      if (reason === 'idle') await sql("UPDATE sessions SET last_active_at = now() - interval '15 minutes' WHERE token_hash = $1", [hash]);
      if (reason === 'absolute') await sql("UPDATE sessions SET absolute_expires_at = now() - interval '1 second' WHERE token_hash = $1", [hash]);
      if (reason === 'revoked grant') await sql('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1', [ownerId]);
      if (reason === 'disabled account') await sql("UPDATE users SET status = 'disabled' WHERE id = $1", [ownerId]);
      const [bus] = await sql("SELECT id FROM buses WHERE code = 'TB1'");
      const live = (await getBusLive(db, bus.id))!;
      let delivered = false;
      socket.on('bus:update', () => { delivered = true; });
      hub.publishBus(live, collegeIds.existing);
      await expect(disconnected).resolves.toBe('io server disconnect');
      expect(delivered).toBe(false);
    } finally {
      socket.close();
      await sql('UPDATE platform_admins SET revoked_at = NULL WHERE user_id = $1', [ownerId]);
      await sql("UPDATE users SET status = 'active' WHERE id = $1", [ownerId]);
    }
  });
});

describe('platform transport operations', () => {
  it('creates and edits scoped routes and rejects a cross-college assignment', async () => {
    const owner = await platformSession(OWNER);
    const request = (method: string, path: string, body?: unknown) =>
      call(method, '/api/super-admin' + path, { ...owner, body });
    const created = await request('POST', '/routes', { collegeId: collegeIds.north, code: 'PR-01', name: 'North shuttle' });
    expect(created.body).toMatchObject({ route: { code: 'PR-01' } });
    expect(created.status).toBe(201);
    const routeId = created.body.route.id;
    const stops = await request('PUT', `/routes/${routeId}/stops`, {
      stops: [
        { position: 0, name: 'North gate', lat: 12, lng: 77 },
        { position: 1, name: 'North library', lat: 12.01, lng: 77.01 }
      ]
    });
    expect(stops.status).toBe(200);
    expect(stops.body.route.stops.map((s: { name: string }) => s.name)).toEqual(['North gate', 'North library']);
    const scheduled = await request('PUT', `/routes/${routeId}/schedules`, {
      schedules: [{ departureTime: '09:15', arrivalTime: '09:45', days: [1, 3] }]
    });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.route.schedules).toEqual([expect.objectContaining({ departureTime: '09:15', days: [1, 3] })]);

    const [{ id: driverId }] = await sql<{ id: number }>(
      `INSERT INTO users (email, full_name, role, password_hash, college_id)
       SELECT 'second-north-driver@platform.test', 'North Driver', 'driver', password_hash, $1
       FROM users WHERE email = $2 RETURNING id`, [collegeIds.north, DRIVER]
    );
    const [{ id: busId }] = await sql<{ id: number }>("INSERT INTO buses (code, capacity, college_id) VALUES ('PR-BUS', 25, $1) RETURNING id", [collegeIds.north]);
    await sql('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [busId, collegeIds.north]);
    const crossCollege = await request('POST', '/assignments', {
      collegeId: collegeIds.existing, driverId, busId, routeId
    });
    expect(crossCollege.status).toBe(422);
    const assignment = await request('POST', '/assignments', { collegeId: collegeIds.north, driverId, busId, routeId });
    expect(assignment.status).toBe(201);
    await expect(request('PATCH', `/routes/${routeId}`, { name: 'North shuttle', status: 'disabled' }))
      .resolves.toMatchObject({ status: 409 });
    await expect(request('POST', `/assignments/${assignment.body.assignmentId}/release`, { reason: 'Test release' }))
      .resolves.toMatchObject({ status: 204 });
    expect((await sql('SELECT active FROM assignments WHERE id = $1', [assignment.body.assignmentId]))[0]).toEqual({ active: false });
    expect((await sql('SELECT route_id FROM bus_live WHERE bus_id = $1', [busId]))[0]).toEqual({ route_id: null });
  });

  it('publishes announcements only to the selected college, resolves incidents, and keeps audit immutable', async () => {
    const owner = await platformSession(OWNER);
    const ordinary = await collegeLogin(NEW_ADMIN, 'admin', passwordAfterLink);
    const north = await collegeLogin(NORTH_STUDENT, 'student');
    const platformPath = '/api/super-admin';
    expect((await call('GET', platformPath + '/audit', ordinary)).status).toBe(403);
    const [fixture] = await sql<{ id: number; driver_id: number; bus_id: number }>("SELECT id, driver_id, bus_id FROM trips ORDER BY id LIMIT 1");
    const [incident] = await sql<{ id: number }>(
      "INSERT INTO incidents (type, bus_id, reported_by, trip_id) VALUES ('DELAY', $1, $2, $3) RETURNING id",
      [fixture!.bus_id, fixture!.driver_id, fixture!.id]
    );
    const resolution = await call('POST', platformPath + `/incidents/${incident!.id}/resolve`, { ...owner, body: { reason: 'Confirmed clear' } });
    expect(resolution.status).toBe(204);
    expect(resolution.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const incidentRow = (await sql('SELECT status, platform_resolved_by FROM incidents WHERE id = $1', [incident!.id]))[0];
    expect(incidentRow).toEqual({ status: 'resolved', platform_resolved_by: await userIdOf(OWNER) });

    const title = 'North shuttle advisory';
    expect((await call('POST', platformPath + '/announcements', { ...owner, body: {
      collegeIds: [collegeIds.north], title, body: 'Follow the posted departure schedule.', severity: 'alert'
    } })).status).toBe(201);
    expect((await call('GET', '/api/announcements', north)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({ title })]));
    expect((await call('GET', '/api/announcements', ordinary)).body.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ title })]));

    expect((await call('GET', platformPath + '/audit?filter=' + resolution.headers['x-request-id'], owner)).body.items)
      .toEqual([expect.objectContaining({ entity: 'incident', meta: expect.objectContaining({ reason: 'Confirmed clear', outcome: 'succeeded', requestId: resolution.headers['x-request-id'] }) })]);
    await expect(sql("UPDATE audit_events SET action = action WHERE action = 'platform.incident_resolved'"))
      .rejects.toThrow('Audit events are append-only');
    expect((await call('GET', platformPath + '/system-health', owner)).body)
      .toMatchObject({ database: 'reachable', migrationsApplied: 45 });
  });
});

describe('Phase 5 public student enrollment (synthetic colleges)', () => {
  const slug = 'directory-approved';
  const enroll = (fields: object = {}, email = 'public-signup@example.test') => call('POST', '/api/auth/signup', { body: { email, fullName:'Fixture student', password:PASSWORD, ...fields } });
  const directory = (q: string, after = '') => call('GET', '/api/auth/student-colleges?q=' + encodeURIComponent(q) + (after ? '&after=' + after : ''));
  let id: number, owner: Session, actor: number;
  const control = (enabled: boolean, session: Partial<Session> = {}, collegeId = id) =>
    call('PUT', '/api/super-admin/colleges/'+collegeId+'/public-enrollment', {...session,body:{enabled}});

  beforeAll(async () => {
    actor = await userIdOf(OWNER);
    id = (await createCollege(db, {slug,name:'Directory Fixture College'},actor)).id;
    await runtime.provisionCollege(id);
    owner = await platformSession(OWNER);
  });

  it('keeps the migration and new colleges private by default, enforces platform scope/CSRF/step-up, and audits a single opt-in', async () => {
    expect((await directory('Directory Fixture')).body).toEqual({items:[],next:null});
    expect((await control(true)).status).toBe(401);
    expect((await control(true,await ownerCollegeSession())).status).toBe(403);
    expect((await control(true,{cookie:owner.cookie})).status).toBe(403);
    expect((await control(true,await platformSession(OWNER,null))).body.error.code).toBe('REAUTH_REQUIRED');
    expect((await control(true,owner)).body.college.publicStudentEnrollment).toBe(true);
    expect((await control(true,owner)).status).toBe(200);
    expect(await sql("SELECT actor_id FROM audit_events WHERE action='college.public_enrollment_enabled' AND entity_id=$1",[String(id)])).toEqual([{actor_id:actor}]);
  });

  it('only returns active opted-in names and slugs, bounds results, and treats wildcards literally', async () => {
    const r = await directory('DIRECTORY Fixture');
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.body).toEqual({items:[{slug,name:'Directory Fixture College'}],next:null});
    for (const q of ['Paused Campus','Closed Campus','%','_']) expect((await directory(q)).body.items).toEqual([]);
    expect((await directory('x'.repeat(81))).status).toBe(400);
    await sql("INSERT INTO colleges(slug,name,public_student_enrollment) SELECT 'page-'||n,'Paged directory '||n,true FROM generate_series(1,28) n");
    const a=await directory('Paged directory'), b=await directory('Paged directory',a.body.next);
    expect(a.body.items).toHaveLength(25); expect(b.body.items).toHaveLength(3); expect(b.body.next).toBeNull();
    expect(new Set([...a.body.items,...b.body.items].map((x:{slug:string})=>x.slug)).size).toBe(28);
  });

  it('binds the account and issued session to the selected college without claiming verified affiliation or email', async () => {
    const result=await enroll({collegeSlug:slug});
    expect(result.status).toBe(201); expect(result.body.user.role).toBe('student');
    expect(await sql('SELECT college_id,role,student_enrollment_method,recovery_email_verified_address FROM users WHERE id=$1',[result.body.user.id]))
      .toEqual([{college_id:id,role:'student',student_enrollment_method:'self_declared',recovery_email_verified_address:null}]);
    expect((await call('GET','/api/campus',{cookie:result.cookie})).body.campus.name).toBe('Directory Fixture College');
    expect((await enroll({collegeSlug:slug})).status).toBe(409);
  });

  it('rejects private, suspended, archived or missing choices uniformly and requires an explicit production enrollment path', async () => {
    for (const collegeSlug of ['existing-campus','paused-campus','closed-campus','not-a-college']) {
      const r=await enroll({collegeSlug},'not-joined@example.test');
      expect([r.status,r.body.error.code]).toEqual([400,'COLLEGE_UNAVAILABLE']);
    }
    await expect(signupCollege(db,{email:'unselected@example.test'},true)).rejects.toMatchObject({code:'INVITATION_REQUIRED'});
    expect(await sql("SELECT id FROM users WHERE email='not-joined@example.test'")).toHaveLength(0);
  });

  it('preserves email-bound, single-use invitations to private colleges without combining the two enrollment paths', async () => {
    const email='private-invited@example.test', token=randomBytes(32).toString('base64url');
    await sql('INSERT INTO student_invitations(email,token_hash,college_id,created_by) VALUES ($1,$2,$3,$4)',[email,sha256(token),collegeIds.existing,actor]);
    expect((await enroll({collegeSlug:slug,invitation:token},email)).status).toBe(400);
    expect((await enroll({invitation:token},'wrong-inbox@example.test')).body.error.code).toBe('INVALID_INVITATION');
    expect((await enroll({invitation:token},email)).status).toBe(201);
    expect((await enroll({invitation:token},email)).body.error.code).toBe('INVALID_INVITATION');
    expect(await sql('SELECT college_id,student_enrollment_method FROM users WHERE email=$1',[email])).toEqual([{college_id:collegeIds.existing,student_enrollment_method:'invitation'}]);
  });

  it('rejects an expired invitation without consuming it, and creates no account for it', async () => {
    const email='expired-invite@example.test', token=randomBytes(32).toString('base64url');
    await sql("INSERT INTO student_invitations(email,token_hash,college_id,created_by,expires_at) VALUES ($1,$2,$3,$4,now() - interval '1 minute')",[email,sha256(token),collegeIds.existing,actor]);
    const r=await enroll({invitation:token},email);
    expect([r.status,r.body.error.code]).toEqual([400,'INVALID_INVITATION']);
    expect(await sql('SELECT count(*)::int AS n FROM student_invitations WHERE token_hash=$1',[sha256(token)])).toEqual([{n:1}]);
    expect(await sql('SELECT id FROM users WHERE email=$1',[email])).toHaveLength(0);
  });

  it('rechecks opt-out when enrollment waits on a concurrent transaction; no account or session is created', async () => {
    const a=await db.connect(), b=await db.connect();
    try {
      await a.query('BEGIN');
      await a.query('UPDATE colleges SET public_student_enrollment=false WHERE id=$1',[id]);
      await b.query('BEGIN');
      const pid = (await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const check = signupCollege(b,{email:'waiting@example.test',collegeSlug:slug},true).then(() => null, (err: unknown) => err);
      let waited = false;
      const deadline = Date.now() + 3_000;
      while (!waited && Date.now() < deadline) {
        waited = (await a.query<{ waiting: boolean }>('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting', [pid])).rows[0]!.waiting;
        if (!waited) await new Promise(resolve => setTimeout(resolve, 10));
      }
      await a.query('COMMIT');
      expect(await check).toMatchObject({code:'COLLEGE_UNAVAILABLE'});
      expect(waited).toBe(true);
    } finally { await a.query('ROLLBACK'); await b.query('ROLLBACK'); a.release(); b.release(); }
    expect(await sql("SELECT status FROM users WHERE email='public-signup@example.test'")).toEqual([{status:'active'}]);
  });

  it('suspension closes public enrollment and reactivation does not silently opt a college back in', async () => {
    await control(true,owner);
    await transitionCollege(db,id,'suspend',actor,{reason:'Test closure'});
    expect((await control(true,owner)).status).toBe(409);
    await transitionCollege(db,id,'reactivate',actor,{});
    expect((await directory(slug)).body.items).toEqual([]);
    expect(await sql("SELECT action FROM audit_events WHERE entity_id=$1 AND action='college.public_enrollment_disabled'",[String(id)])).toHaveLength(1);
  });
});
