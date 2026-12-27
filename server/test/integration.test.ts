import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import pg from 'pg';
import { ROLES, type Role } from '@campusbus/shared';
import { loadConfig, type Config } from '../src/config.js';
import { collegeDb, collegeDbScope, createPool, openRuntimePools } from '../src/db.js';
import { testRuntime } from './runtimeRoles.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { createPlatformSession, createSession, PLATFORM_ABSOLUTE_MS, PLATFORM_IDLE_MS, sha256, SESSION_COOKIE } from '../src/lib/sessions.js';
import { hashPassword } from '../src/lib/passwords.js';
import proxy from '../../client/api/proxy.js';
import { purgeExpired } from '../src/services/retention.js';
import { platformAdmin } from '../src/cli/platform-admin.js';
import { provisionPlatformOwner } from '../src/services/platformOwner.js';
import { recordTelemetry, startTrip } from '../src/services/trips.js';
import { base32Decode, base32Encode, stepAt, TOTP_STEP_S, totpAt } from '../src/lib/totp.js';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const proxyKey = randomBytes(32).toString('hex');
const releaseRevision = randomBytes(20).toString('hex');
const PASSWORD = 'correct-horse-1';
const PLATFORM_MFA_KEY_B64 = randomBytes(32).toString('base64');

let config: Config;
let db: ReturnType<typeof createPool>;
let runtime: Awaited<ReturnType<typeof testRuntime>>;
let hub: LiveHub;
let server: Server;
let base: string;
let driverId = 0;
let adminId = 0;

interface Res {
  status: number;
  body: any;
  cookie?: string;
  headers?: Record<string, string>;
}

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; csrf?: string; origin?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { origin: opts.origin ?? ORIGIN };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  const r = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await r.text();
  const setCookie = r.headers.get('set-cookie');
  const cookie = setCookie ? setCookie.split(';')[0] : undefined;
  return { status: r.status, body: text ? safeJson(text) : null, cookie, headers: Object.fromEntries(r.headers.entries()) };
}
function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

interface Session {
  cookie: string;
  csrf: string;
  user: { id: number; role: string };
}

async function login(email: string, role: Role = 'student', password = PASSWORD): Promise<Session> {
  const r = await call('POST', '/api/auth/login', { body: { email, password, role } });
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken, user: r.body.user };
}

const writeAs = (s: Session) => ({ cookie: s.cookie, csrf: s.csrf });

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);

  config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB,
    APP_ORIGINS: ORIGIN,
    API_PROXY_SECRET: proxyKey,
    ALLOW_SIMULATED_GPS: 'true',
    GEOFENCE_DWELL_MS: '5000',
    PLATFORM_MFA_KEY: PLATFORM_MFA_KEY_B64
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
    limits: { loginFailuresPerAccount: 5, loginPerIp: 10_000, signupPerIp: 10_000, telemetryPerMinute: 100_000, apiPerMinuteIp: 1_000_000 }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  // Fixtures: an admin, two drivers, two buses, two routes (3 stops each).
  const adminHash = await hashPassword(PASSWORD);
  adminId = (await sql<{ id: number }>(
    "INSERT INTO users (email, full_name, role, password_hash) VALUES ('admin@t.test', 'Admin', 'admin', $1) RETURNING id",
    [adminHash]
  ))[0]!.id;
  driverId = (await sql<{ id: number }>(
    "INSERT INTO users (email, full_name, role, password_hash) VALUES ('d1@t.test', 'Driver 1', 'driver', $1) RETURNING id",
    [adminHash]
  ))[0]!.id;
  await sql("INSERT INTO users (email, full_name, role, password_hash) VALUES ('d2@t.test', 'Driver 2', 'driver', $1)", [adminHash]);
  for (const code of ['B1', 'B2']) {
    const b = await sql<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 30) RETURNING id', [code]);
    await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [b[0]!.id]);
  }
  for (const code of ['R1', 'R2']) {
    const r = await sql<{ id: number }>("INSERT INTO routes (code, name) VALUES ($1, $1) RETURNING id", [code]);
    for (const [i, lat] of [28.6692, 28.6752, 28.6812].entries()) {
      await sql('INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, 77.4538)', [r[0]!.id, i, `S${i}`, lat]);
    }
  }
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await runtime.close();
  await db.end();
});

it('loads admin totals and fleet readiness in a single PostgreSQL snapshot', async () => {
  const { cookie } = await login('admin@t.test', 'admin');
  const queries = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const response = await call('GET', '/api/admin/stats', { cookie });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      buses: 2, activeBuses: 2, routes: 2, users: 3, drivers: 2,
      assignedDrivers: 0, unassignedDrivers: 2, activeTrips: 0, openIncidents: 0,
      fleetSetup: { enabledBuses: 2, enabledBusesWithoutAssignment: 2, studentVisibleBuses: 0 },
      serverTime: expect.any(String)
    });
    const counts = queries.mock.calls.filter(([statement]) =>
      typeof statement === 'string' && /FROM buses\b/i.test(statement));
    expect(counts).toHaveLength(1);
  } finally {
    queries.mockRestore();
  }
});

describe('runtime database identities', () => {
  it('refuses unsafe production bindings before a connection is made', async () => {
    const production = { ...config, env: 'production' as const };
    await expect(openRuntimePools(production)).rejects.toThrow('TENANT_DATABASE_URL');
    await expect(openRuntimePools({ ...production, tenantDatabaseUrl: TEST_DB })).rejects.toThrow('distinct');
    const cross = new URL(TEST_DB);
    cross.username = 'tenant_other';
    cross.pathname = '/different';
    await expect(openRuntimePools({ ...production, tenantDatabaseUrl: cross.href })).rejects.toThrow('same database');
  });

  it('separates logins, bounds total pools, blocks re-scoping and denies base table access', async () => {
    const scoped = collegeDb(runtime.db, 1);
    const pool = collegeDbScope(scoped)!.pool as pg.Pool;
    // Three one-connection slots are reserved for synthetic colleges created
    // later in this suite; every registration must remain within total 10.
    expect(pool.options.max! + runtime.db.options.max!).toBe(7);
    const tenant = (await scoped.query('SELECT current_user')).rows[0].current_user;
    const platform = (await runtime.db.query('SELECT current_user')).rows[0].current_user;
    expect(tenant).not.toBe(platform);
    expect(() => collegeDb(scoped, 2)).toThrow('Cannot change college scope');
    for (const statement of [
      'SELECT * FROM public.users',
      'SELECT password_hash FROM users',
      'SELECT token_hash FROM sessions',
      'SELECT * FROM public.platform_admins',
      'UPDATE audit_events SET action = action WHERE false',
      'DELETE FROM public.schema_migrations WHERE false'
    ]) await expect(scoped.query(statement)).rejects.toMatchObject({ code: '42501' });
    for (const statement of [
      'DELETE FROM public.platform_admins WHERE false',
      'DELETE FROM public.schema_migrations WHERE false',
      'DELETE FROM public.audit_events WHERE false'
    ]) await expect(runtime.db.query(statement)).rejects.toMatchObject({ code: '42501' });
    expect((await pool.query('SELECT college_id FROM campus_tenant.buses')).rows.every(row => Number(row.college_id) === 1)).toBe(true);
    // An authenticated tenant's database login remains bound without a GUC;
    // conflicting context is denied even through raw SQL, independent of HTTP.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('campusbus.college_id','2',true)");
      await expect(c.query('SELECT * FROM campus_tenant.buses')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('health and public surface', () => {
  it('reports liveness and readiness', async () => {
    expect((await call('GET', '/api/health')).status).toBe(200);
    const ready = await fetch(base + '/api/ready');
    expect(ready.status).toBe(200);
    expect(ready.headers.get('X-CampusBus-Revision')).toBe(releaseRevision);
  });
  it('requires sign-in for route data and announcements', async () => {
    expect((await call('GET', '/api/routes')).status).toBe(401);
    expect((await call('GET', '/api/announcements')).status).toBe(401);
  });
});

describe('sign-up and sign-in', () => {
  it('creates students only and sets an HttpOnly, SameSite=Strict session cookie', async () => {
    const r = await call('POST', '/api/auth/signup', {
      body: { email: 'Stu@Test.dev', fullName: 'Stu', password: PASSWORD }
    });
    expect(r.status).toBe(201);
    expect(r.body.user.role).toBe('student');
    expect(r.body.user.email).toBe('stu@test.dev');
    const raw = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ email: 'stu@test.dev', password: PASSWORD, role: 'student' })
    });
    const setCookie = raw.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
  });
  it('rejects duplicate email registration with 409', async () => {
    const r = await call('POST', '/api/auth/signup', { body: { email: 'stu@test.dev', fullName: 'Again', password: PASSWORD } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EMAIL_TAKEN');
  });
  it('rejects empty and malformed submissions with field details', async () => {
    const r = await call('POST', '/api/auth/signup', { body: { email: 'nope', fullName: '', password: 'short' } });
    expect(r.status).toBe(400);
    expect(r.body.error.details.length).toBeGreaterThan(0);
    expect((await call('POST', '/api/auth/signup', { body: null })).status).toBe(400);
  });
  it('cannot escalate role through public sign-up (mass assignment)', async () => {
    const r = await call('POST', '/api/auth/signup', {
      body: { email: 'evil@test.dev', fullName: 'Evil', password: PASSWORD, role: 'admin' }
    });
    expect(r.status).toBe(400);
    expect(r.body.error.details[0].message).toMatch(/Unrecognized key/);
  });
  it('shares the password failure budget across both entry points and locks the account', async () => {
    await call('POST', '/api/auth/signup', { body: { email: 'lock@test.dev', fullName: 'L', password: PASSWORD } });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const college = i % 2 === 0;
      statuses.push((await call('POST', college ? '/api/auth/login' : '/api/super-admin/login', {
        body: { email: 'lock@test.dev', password: 'wrong-password-1', ...(college && { role: 'student' }) }
      })).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
    expect((await call('POST', '/api/auth/login', { body: { email: 'lock@test.dev', password: PASSWORD, role: 'student' } })).status).toBe(429);
  });
});

describe('role-specific sign-in', () => {
  const matrix = ROLES.flatMap((accountRole) => ROLES.map((loginRole) => ({ accountRole, loginRole })));
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });

  it.each(matrix)('checks a $accountRole account at the $loginRole portal', async ({ accountRole, loginRole }) => {
    const email = `role-${accountRole}-${loginRole}@t.test`;
    const [account] = await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, 'Role test', $2, $3) RETURNING id",
      [email, accountRole, passwordHash]
    );
    const response = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD, role: loginRole } });
    const sessions = await sql('SELECT 1 FROM sessions WHERE user_id = $1', [account!.id]);
    if (accountRole === loginRole) {
      expect(response.status).toBe(200);
      expect(response.body.user.role).toBe(accountRole);
      expect(response.cookie).toBeDefined();
      expect(sessions).toHaveLength(1);
    } else {
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(response.cookie).toBeUndefined();
      expect(sessions).toHaveLength(0);
    }
  });

  it.each(ROLES)('refuses disabled %s accounts even at the matching portal', async (role) => {
    const email = `disabled-${role}@t.test`;
    const [account] = await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash, status) VALUES ($1, 'Disabled test', $2, $3, 'disabled') RETURNING id",
      [email, role, passwordHash]
    );
    const response = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD, role } });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('ACCOUNT_DISABLED');
    expect(response.cookie).toBeUndefined();
    expect(await sql('SELECT 1 FROM sessions WHERE user_id = $1', [account!.id])).toHaveLength(0);
  });

  it.each([{}, { role: 'operator' }])('requires an explicit supported role: %j', async (fields) => {
    const response = await call('POST', '/api/auth/login', {
      body: { email: 'admin@t.test', password: PASSWORD, ...fields }
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(response.cookie).toBeUndefined();
  });
});

describe('authorization and CSRF', () => {
  let student: Session;
  beforeAll(async () => {
    await call('POST', '/api/auth/signup', { body: { email: 'authz@test.dev', fullName: 'Authz', password: PASSWORD } });
    student = await login('authz@test.dev');
  });
  it('blocks unauthenticated and student access to admin APIs', async () => {
    expect((await call('GET', '/api/admin/buses')).status).toBe(401);
    expect((await call('GET', '/api/admin/buses', { cookie: student.cookie })).status).toBe(403);
    expect((await call('GET', '/api/admin/fleet', { cookie: student.cookie })).status).toBe(403);
  });
  it('blocks a student from posting driver telemetry', async () => {
    const r = await call('POST', '/api/driver/trips/1/telemetry', {
      cookie: student.cookie,
      csrf: student.csrf,
      body: { seq: 1, lat: 28.6, lng: 77.4, accuracyM: 5, recordedAt: new Date().toISOString() }
    });
    expect(r.status).toBe(403);
  });
  it('rejects state-changing requests without the synchroniser token', async () => {
    const r = await call('POST', '/api/auth/logout', { cookie: student.cookie });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_FAILED');
  });
  it('rejects a cross-site login even without an Origin or existing session', async () => {
    const response = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'sec-fetch-site': 'cross-site' }
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN_ORIGIN' } });
  });
  it('rejects cross-origin state-changing requests', async () => {
    const r = await call('POST', '/api/auth/logout', { cookie: student.cookie, csrf: student.csrf, origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FORBIDDEN_ORIGIN');
  });
  it('treats an expired or revoked session as signed out', async () => {
    await db.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [student.user.id]);
    expect((await call('GET', '/api/auth/me', { cookie: student.cookie })).status).toBe(401);
  });
});

describe('admin provisioning and conflicts', () => {
  let admin: Session;
  beforeAll(async () => {
    admin = await login('admin@t.test', 'admin');
  });

  it('admin creates a driver; disabling revokes sessions and blocks sign-in', async () => {
    const created = await call('POST', '/api/admin/drivers', {
      ...writeAs(admin),
      body: { email: 'temp.driver@t.test', fullName: 'Temp', password: PASSWORD }
    });
    expect(created.status).toBe(201);
    const tempId = created.body.user.id;
    const tempSession = await login('temp.driver@t.test', 'driver');
    expect((await call('GET', '/api/auth/me', { cookie: tempSession.cookie })).status).toBe(200);
    const disabled = await call('PATCH', `/api/admin/users/${tempId}`, { ...writeAs(admin), body: { status: 'disabled' } });
    expect(disabled.status).toBe(200);
    expect((await call('GET', '/api/auth/me', { cookie: tempSession.cookie })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { body: { email: 'temp.driver@t.test', password: PASSWORD, role: 'driver' } })).status).toBe(403);
  });

  it('a disabled administrator is refused every API, the live socket and new sign-ins', async () => {
    const hash = await hashPassword(PASSWORD);
    const secondId = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('disabled.admin@t.test', 'Second Admin', 'admin', $1) RETURNING id",
      [hash]
    ))[0]!.id;
    const second = await login('disabled.admin@t.test', 'admin');
    expect((await call('GET', '/api/admin/fleet', { cookie: second.cookie })).status).toBe(200);
    const unusedTicket = await ticketFor(second);
    const socket = await connectSocket(await ticketFor(second));
    try {
      const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
      const disabled = await call('PATCH', `/api/admin/users/${secondId}`, { ...writeAs(admin), body: { status: 'disabled' } });
      expect(disabled.status).toBe(200);
      await expect(disconnected).resolves.toBe('io server disconnect');
      expect((await call('GET', '/api/auth/me', { cookie: second.cookie })).status).toBe(401);
      expect((await call('GET', '/api/admin/fleet', { cookie: second.cookie })).status).toBe(401);
      expect((await call('GET', '/api/admin/stats', { cookie: second.cookie })).status).toBe(401);
      expect((await call('POST', '/api/auth/login', { body: { email: 'disabled.admin@t.test', password: PASSWORD, role: 'admin' } })).status).toBe(403);
      await expect(connectSocket(unusedTicket)).rejects.toThrow('UNAUTHENTICATED');
    } finally {
      socket.close();
    }
  });

  it('admin cannot disable their own account', async () => {
    const r = await call('PATCH', `/api/admin/users/${admin.user.id}`, { ...writeAs(admin), body: { status: 'disabled' } });
    expect(r.status).toBe(422);
  });

  it('rejects invalid stop ordering', async () => {
    const r = await call('PUT', '/api/admin/routes/1/stops', {
      ...writeAs(admin),
      body: {
        stops: [
          { position: 0, name: 'A', lat: 28.6, lng: 77.4 },
          { position: 2, name: 'B', lat: 28.61, lng: 77.4 }
        ]
      }
    });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_STOP_ORDER');
  });

  it('prevents conflicting active assignments for a driver or bus', async () => {
    const busId = (await sql<{ id: number }>("SELECT id FROM buses WHERE code = 'B1'"))[0]!.id;
    const r1 = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId, busId, routeId: 1 } });
    expect(r1.status).toBe(201);
    const second = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId, busId: 2, routeId: 2 } });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DRIVER_ALREADY_ASSIGNED');
    const d2 = (await sql<{ id: number }>("SELECT id FROM users WHERE email = 'd2@t.test'"))[0]!.id;
    const busConflict = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: d2, busId, routeId: 2 } });
    expect(busConflict.status).toBe(409);
    expect(busConflict.body.error.code).toBe('BUS_ALREADY_ASSIGNED');
  });

  it('cannot assign a non-driver or reference a missing route', async () => {
    const r = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: adminId, busId: 2, routeId: 1 } });
    expect(r.status).toBe(422);
    const m = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: 999999, busId: 2, routeId: 1 } });
    expect([404, 422]).toContain(m.status);
  });

  it('audits administrative actions without secrets', async () => {
    const rows = await sql<{ action: string; meta: unknown }>('SELECT action, meta FROM audit_events');
    expect(rows.some((r) => r.action === 'user.disabled')).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/password|correct-horse/i);
  });
});

describe('trips, telemetry and concurrency', () => {
  let d1: Session;
  let d2: Session;
  let adminSession: Session;
  let tripId = 0;
  let t0 = 0;

  beforeAll(async () => {
    d1 = await login('d1@t.test', 'driver');
    d2 = await login('d2@t.test', 'driver');
    adminSession = await login('admin@t.test', 'admin');
    t0 = Date.now() - 30_000;
  });

  const sample = (seq: number, lat: number, atMs: number, extra: Record<string, unknown> = {}) => ({
    seq,
    lat,
    lng: 77.4538,
    accuracyM: 6,
    recordedAt: new Date(atMs).toISOString(),
    ...extra
  });

  it('records a college cancellation and refuses to start the cancelled departure', async () => {
    const timetable = await call('PUT', '/api/admin/routes/1/schedules', {
      ...writeAs(adminSession), body: { schedules: [{ departureTime: '13:30', days: [1, 2, 3, 4, 5, 6, 7], arrivalTime: '14:00', direction: 'To campus' }] }
    });
    expect(timetable.status).toBe(200);
    const schedule = timetable.body.route.schedules[0];
    expect(schedule).toMatchObject({ arrivalTime: '14:00', direction: 'To campus' });
    const dateIso = (await db.query<{ day: string }>("SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day")).rows[0]!.day;
    const body = { scheduleId: schedule.id, date: dateIso, status: 'cancelled', note: 'Road closure' };
    expect((await call('PUT', '/api/admin/routes/1/service-notice', { ...writeAs(adminSession), body })).status).toBe(204);
    const student = await login('authz@test.dev');
    const notices = await call('GET', '/api/service-notices', writeAs(student));
    expect(notices.body.notices[0]).toMatchObject({ status: 'cancelled', note: 'Road closure' });
    const rejected = await call('POST', '/api/driver/trips', { ...writeAs(d1), body: { scheduleId: schedule.id } });
    expect(rejected.body.error.code).toBe('TRIP_CANCELLED');
    expect((await call('PUT', '/api/admin/routes/1/service-notice', { ...writeAs(adminSession), body: { ...body, status: 'clear' } })).status).toBe(204);
  });

  it('refuses a stale assignment precondition without starting the replacement trip', async () => {
    const before = await call('GET', '/api/driver/assignment', { cookie: d1.cookie });
    const rejected = await call('POST', '/api/driver/trips', {
      ...writeAs(d1), body: { assignmentId: before.body.assignment.id + 1 }
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('ASSIGNMENT_CHANGED');
    const after = await call('GET', '/api/driver/assignment', { cookie: d1.cookie });
    expect(after.body.activeTrip).toBeNull();
    expect(after.body.assignment.id).toBe(before.body.assignment.id);
  });

  it('concurrent trip start requests yield exactly one success', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => call('POST', '/api/driver/trips', { ...writeAs(d1), body: {} }))
    );
    const created = results.filter((r) => r.status === 201);
    expect(created.length).toBe(1);
    expect(results.filter((r) => r.status === 409).length).toBe(5);
    tripId = created[0]!.body.trip.id;
  });

  it('reports occupancy only on the assigned active trip and exposes it in the campus fleet', async () => {
    const driver = await login('d1@t.test', 'driver');
    const admin = await login('admin@t.test', 'admin');
    const path = `/api/driver/trips/${tripId}/occupancy`;
    expect((await call('PUT', path, { ...writeAs(await login('d2@t.test', 'driver')), body: { passengers: 3 } })).status).toBe(404);
    expect((await call('PUT', path, { ...writeAs(driver), body: { passengers: 200 } })).status).toBe(422);
    expect((await call('PUT', path, { ...writeAs(driver), body: { passengers: 3 } })).status).toBe(200);
    const fleet = await call('GET', '/api/admin/fleet', writeAs(admin));
    expect(fleet.body.buses.find((bus: { tripId: number }) => bus.tripId === tripId).passengerCount).toBe(3);
  });

  it('a second driver cannot start a trip on the same bus', async () => {
    // d2 has no assignment, so this should be a 409 NO_ASSIGNMENT, never a second trip.
    const r = await call('POST', '/api/driver/trips', { ...writeAs(d2), body: {} });
    expect(r.status).toBe(409);
  });

  it('driver cannot send telemetry for another driver\'s trip', async () => {
    const r = await call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d2), body: sample(1, 28.6692, t0) });
    expect(r.status).toBe(404);
  });

  it('rejects invalid coordinates, low accuracy and future timestamps', async () => {
    const send = (body: Record<string, unknown>) => call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d1), body });
    expect((await send(sample(1, 91, t0))).body.error.code).toBe('INVALID_COORDINATES');
    expect((await send(sample(1, 28.6692, t0, { lat: 0, lng: 0 }))).body.error.code).toBe('INVALID_COORDINATES');
    expect((await send(sample(1, 28.6692, t0, { accuracyM: 900 }))).body.error.code).toBe('LOW_ACCURACY');
    expect((await send(sample(1, 28.6692, Date.now() + 3_600_000))).body.error.code).toBe('FUTURE_TIMESTAMP');
    expect((await send(sample(1, 28.6692, t0, { source: 'simulated' }))).body.error.code).toBe('SOURCE_MISMATCH');
  });

  it('accepts a fix, treats a repeated seq as an idempotent duplicate, and rejects out-of-order samples', async () => {
    const send = (body: unknown) => call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d1), body });
    const recordedAt = new Date(t0).toISOString().replace(/Z$/, '123Z');
    const exact = sample(1, 28.6692, t0, { recordedAt });
    const first = await send(exact);
    expect(first.status).toBe(200);
    expect(first.body.accepted).toBe(true);
    expect(Number.isFinite(Date.parse(first.body.acceptedAt))).toBe(true);
    const dup = await send(exact);
    expect(dup.status).toBe(200);
    expect(dup.body).toMatchObject({ accepted: false, reason: 'DUPLICATE', acceptedAt: first.body.acceptedAt });
    const collision = await send({ ...exact, lat: 28.66922 });
    expect(collision.status).toBe(200);
    expect(collision.body).toMatchObject({ accepted: false, reason: 'DUPLICATE' });
    expect(collision.body.acceptedAt).toBeUndefined();
    const older = await send(sample(2, 28.6692, t0 - 1000));
    expect(older.body.error.code).toBe('OUT_OF_ORDER');
  });

  it('rejects implausible jumps but not GPS jitter', async () => {
    const send = (body: unknown) => call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d1), body });
    const jump = await send(sample(2, 28.7692, t0 + 1000));
    expect(jump.body.error.code).toBe('IMPLAUSIBLE_SPEED');
    const jitter = await send(sample(2, 28.6692 + 0.00003, t0 + 1000));
    expect(jitter.body.accepted).toBe(true);
  });

  it('advances the stop cursor after a dwell, never skipping or moving backwards', async () => {
    const send = (body: unknown) => call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d1), body });
    // Fixes at stop 0 (already in progress) confirm arrival after 5 s of dwell.
    const r = await send(sample(3, 28.6692, t0 + 7000));
    expect(r.body.accepted).toBe(true);
    expect(r.body.nextStopIndex).toBe(1);
    const jitterBack = await send(sample(4, 28.6692, t0 + 8000));
    expect(jitterBack.body.nextStopIndex).toBe(1);
  });

  it('shows the moving bus to students and admins via the snapshot API', async () => {
    const student = await login('authz@test.dev');
    const r = await call('GET', '/api/routes/1/live', { cookie: student.cookie });
    expect(r.status).toBe(200);
    const bus = r.body.buses.find((b: any) => b.busCode === 'B1');
    expect(bus.tripActive).toBe(true);
    expect(bus.position.lat).toBeCloseTo(28.6692, 4);
    expect(bus.nextStopIndex).toBe(1);
    const fleet = await call('GET', '/api/admin/fleet', { cookie: adminSession.cookie });
    expect(fleet.body.activeTrips).toBe(1);
  });

  it('opens an eligible live trip chat, delivers updates and scopes posted messages', async () => {
    const student = await login('authz@test.dev');
    const room = `/api/chat/${tripId}`;
    const discovery = await call('GET', '/api/chat', writeAs(student));
    expect(discovery.status).toBe(200);
    expect(discovery.body.rooms.some((entry: { tripId: number }) => entry.tripId === tripId)).toBe(true);
    expect((await call('GET', `${room}/messages`, writeAs(student))).status).toBe(404);
    expect((await call('PUT', `${room}/membership`, writeAs(student))).status).toBe(204);
    const socket = await connectSocket(await ticketFor(student));
    try {
      expect(await socket.timeout(2000).emitWithAck('chat:subscribe', { tripId })).toEqual({ ok: true });
      const delivered = new Promise<number>((resolve) => socket.once('chat:changed', resolve));
      expect((await call('POST', `${room}/messages`, {
        ...writeAs(student), body: { message: 'Waiting at the main gate' }
      })).status).toBe(201);
      expect(await delivered).toBe(tripId);
      const history = await call('GET', `${room}/messages`, writeAs(student));
      expect(history.body.messages[0]).toMatchObject({ body: 'Waiting at the main gate', own: true });
      expect((await call('GET', `${room}/messages`, writeAs(d1))).status).toBe(404);
    } finally {
      socket.close();
    }
  });

  it('ending the trip removes live status and rejects further telemetry', async () => {
    const live = () => sql<{ version: number; trip_active: boolean }>(
      'SELECT version, trip_active FROM bus_live WHERE trip_id = $1', [tripId]
    );
    const before = await live();
    expect(before).toEqual([{ version: expect.any(Number), trip_active: true }]);
    const end = () => call('POST', `/api/driver/trips/${tripId}/end`, { ...writeAs(d1), body: {} });
    const [ended, duplicate] = await Promise.all([end(), end()]);
    expect(ended.status).toBe(200);
    expect(ended.body.trip).toMatchObject({ id: tripId, status: 'ended', endedAt: expect.any(String) });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.trip).toEqual(ended.body.trip);
    const again = await end();
    expect(again.status).toBe(200);
    expect(again.body.trip).toEqual(ended.body.trip);
    expect(await live()).toEqual([{ version: before[0]!.version + 1, trip_active: false }]);
    expect(await sql('SELECT status, end_reason, ended_at FROM trips WHERE id = $1', [tripId])).toEqual([
      { status: 'ended', end_reason: 'completed', ended_at: new Date(ended.body.trip.endedAt) }
    ]);
    const late = await call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(d1), body: sample(9, 28.6692, Date.now() - 1000) });
    expect(late.status).toBe(409);
    const student = await login('authz@test.dev');
    const r = await call('GET', '/api/routes/1/live', { cookie: student.cookie });
    expect(r.body.buses.find((b: any) => b.busCode === 'B1').tripActive).toBe(false);
    expect((await call('POST', `/api/chat/${tripId}/messages`, { ...writeAs(student), body: { message: 'Too late' } })).status).toBe(409);
    expect((await call('GET', `/api/chat/${tripId}/messages`, writeAs(d1))).status).toBe(200);
    expect((await call('GET', `/api/chat/${tripId}/messages`, writeAs(d2))).status).toBe(404);
  });

  it('refuses simulated trips when simulation is disabled', async () => {
    // Production with simulation enabled now fails closed at startup instead of silently overriding.
    expect(() =>
      loadConfig({ NODE_ENV: 'production', DATABASE_URL: TEST_DB, COOKIE_SECURE: 'true', API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), ALLOW_SIMULATED_GPS: 'true' })
    ).toThrow(/ALLOW_SIMULATED_GPS/);
    const off = loadConfig({ NODE_ENV: 'production', DATABASE_URL: TEST_DB, COOKIE_SECURE: 'true', API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), });
    expect(off.simulatedGpsAllowed).toBe(false);
  });

  it('disabling a bus with an active trip is refused', async () => {
    const started = await call('POST', '/api/driver/trips', { ...writeAs(d1), body: {} });
    expect(started.status).toBe(201);
    const busId = (await sql<{ id: number }>("SELECT id FROM buses WHERE code = 'B1'"))[0]!.id;
    const r = await call('PATCH', `/api/admin/buses/${busId}`, { ...writeAs(adminSession), body: { status: 'disabled' } });
    expect(r.status).toBe(409);
    await call('POST', `/api/driver/trips/${started.body.trip.id}/end`, { ...writeAs(d1), body: {} });
  });
});

async function ticketFor(session: Session) {
  const response = await call('POST', '/api/auth/socket-ticket', writeAs(session));
  expect(response.status).toBe(201);
  return response.body.ticket as string;
}

function connectSocket(ticket?: string, origin = ORIGIN): Promise<Socket> {
  const socket = ioClient(base, {
    path: '/socket.io', auth: { ticket }, extraHeaders: { origin }, reconnection: false, transports: ['websocket']
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

describe('split frontend HTTP and direct realtime', () => {
  it('forwards cookies and CSRF through the frontend and authenticates a cookie-free socket', async () => {
    const previousBackend = process.env.CAMPUSBUS_BACKEND_ORIGIN;
    const previousKey = process.env.API_PROXY_SECRET;
    process.env.CAMPUSBUS_BACKEND_ORIGIN = base;
    process.env.API_PROXY_SECRET = proxyKey;
    const frontend = createServer((req, res) => {
      // Model the Vercel API route before its SPA fallback.
      const url = new URL(req.url ?? '/', ORIGIN);
      url.searchParams.append('__campusbus_path', url.pathname.slice('/api/'.length));
      req.url = '/api/proxy?' + url.searchParams.toString();
      void proxy(req, res);
    });
    await new Promise<void>((resolve) => frontend.listen(0, '127.0.0.1', resolve));
    const frontendBase = `http://127.0.0.1:${(frontend.address() as AddressInfo).port}`;
    try {
      const before = await fetch(frontendBase + '/api/auth/me');
      expect(before.status).toBe(401);
      const registration = await fetch(frontendBase + '/api/auth/signup', {
        method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'split@t.test', fullName: 'Split test', password: PASSWORD })
      });
      expect(registration.status).toBe(201);
      expect(registration.headers.get('cache-control')).toMatch(/no-store/);
      const saved = registration.headers.get('set-cookie')!;
      expect(saved).toMatch(/HttpOnly/);
      expect(saved).toMatch(/SameSite=Strict/);
      expect(saved).not.toMatch(/Domain=/i);
      const cookie = saved.split(';')[0]!;
      const me = await fetch(frontendBase + '/api/auth/me', { headers: { cookie } });
      expect(me.status).toBe(200);
      const { csrfToken } = await me.json() as { csrfToken: string };
      const issue = () => fetch(frontendBase + '/api/auth/socket-ticket', {
        method: 'POST', headers: { origin: ORIGIN, cookie, 'x-csrf-token': csrfToken }
      });
      const response = await issue();
      expect(response.status).toBe(201);
      const { ticket } = await response.json() as { ticket: string };
      const socket = await connectSocket(ticket);
      socket.close();
      const fresh = await issue();
      const reconnected = await connectSocket((await fresh.json() as { ticket: string }).ticket);
      expect(reconnected.connected).toBe(true);
      reconnected.close();

      const badOrigin = await fetch(frontendBase + '/api/auth/me', { headers: { cookie, origin: 'https://other.example' } });
      expect(badOrigin.status).toBe(403);
      const unknown = await fetch(frontendBase + '/api/absent');
      expect(unknown.status).toBe(404);
      expect(unknown.headers.get('content-type')).toMatch(/application\/json/);
      const logout = await fetch(frontendBase + '/api/auth/logout', { method: 'POST', headers: { origin: ORIGIN, cookie, 'x-csrf-token': csrfToken } });
      expect(logout.status).toBe(204);
      expect(logout.headers.get('set-cookie')).toMatch(/Expires=/i);
      expect((await fetch(frontendBase + '/api/auth/me', { headers: { cookie } })).status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => frontend.close(() => resolve()));
      if (previousBackend === undefined) delete process.env.CAMPUSBUS_BACKEND_ORIGIN;
      else process.env.CAMPUSBUS_BACKEND_ORIGIN = previousBackend;
      if (previousKey === undefined) delete process.env.API_PROXY_SECRET;
      else process.env.API_PROXY_SECRET = previousKey;
    }
  });
});

describe('realtime fan-out', () => {
  it('rejects unauthenticated sockets and restricts fleet to admins', async () => {
    await expect(connectSocket()).rejects.toThrow('UNAUTHENTICATED');
    const student = await login('authz@test.dev');
    const s = await connectSocket(await ticketFor(student));
    const fleetAck = await new Promise<any>((resolve) => s.emit('fleet:subscribe', {}, resolve));
    expect(fleetAck.ok).toBe(false);
    expect(fleetAck.error.code).toBe('FORBIDDEN');
    s.close();
  });

  it('requires a session, the allowed origin and CSRF to issue a ticket', async () => {
    const student = await login('authz@test.dev');
    expect((await call('POST', '/api/auth/socket-ticket')).status).toBe(401);
    expect((await call('POST', '/api/auth/socket-ticket', { cookie: student.cookie })).body.error.code).toBe('CSRF_FAILED');
    expect((await call('POST', '/api/auth/socket-ticket', { ...writeAs(student), origin: 'https://other.example' })).status).toBe(403);
    expect((await call('GET', '/api/routes', { cookie: student.cookie, origin: 'https://other.example' })).status).toBe(403);
  });

  it('limits ticket generation per authenticated user', async () => {
    const email = 'ticket-limit@t.test';
    await call('POST', '/api/auth/signup', { body: { email, fullName: 'Ticket limit', password: PASSWORD } });
    const student = await login(email);
    for (let count = 0; count < 30; count += 1) await ticketFor(student);
    expect((await call('POST', '/api/auth/socket-ticket', writeAs(student))).status).toBe(429);
    expect((await call('POST', '/api/auth/socket-ticket', writeAs(await login('admin@t.test', 'admin')))).status).toBe(201);
  });

  it('stores only a ticket hash and enforces atomic, origin-bound single use', async () => {
    const student = await login('authz@test.dev');
    const ticket = await ticketFor(student);
    const stored = await sql<{ ticket_hash: string; ttl: number }>(
      'SELECT ticket_hash, extract(epoch FROM expires_at - now())::int AS ttl FROM socket_tickets WHERE ticket_hash = $1',
      [sha256(ticket)]
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]!.ticket_hash).not.toBe(ticket);
    expect(stored[0]!.ttl).toBeGreaterThan(0);
    expect(stored[0]!.ttl).toBeLessThanOrEqual(60);
    await expect(connectSocket(ticket, 'https://other.example')).rejects.toThrow();
    const attempts = await Promise.allSettled([connectSocket(ticket), connectSocket(ticket)]);
    for (const attempt of attempts) if (attempt.status === 'fulfilled') attempt.value.close();
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    await expect(connectSocket(ticket)).rejects.toThrow('UNAUTHENTICATED');
  });

  it('rejects malformed, expired and revoked tickets and disconnects on logout', async () => {
    const student = await login('authz@test.dev');
    const expired = await ticketFor(student);
    await sql("UPDATE socket_tickets SET expires_at = now() - interval '1 second' WHERE ticket_hash = $1", [sha256(expired)]);
    await expect(connectSocket(expired)).rejects.toThrow('UNAUTHENTICATED');
    await expect(connectSocket('malformed')).rejects.toThrow('UNAUTHENTICATED');
    const socket = await connectSocket(await ticketFor(student));
    const unused = await ticketFor(student);
    try {
      const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
      expect((await call('POST', '/api/auth/logout', writeAs(student))).status).toBe(204);
      await expect(disconnected).resolves.toBe('io server disconnect');
      await expect(connectSocket(unused)).rejects.toThrow('UNAUTHENTICATED');
    } finally {
      socket.close();
    }
  });

  it('expires the connection at the underlying session deadline', async () => {
    const student = await login('authz@test.dev');
    const ticket = await ticketFor(student);
    await sql("UPDATE sessions SET expires_at = now() + interval '2 seconds' WHERE token_hash = $1", [sha256(student.cookie.split('=')[1]!)]);
    const socket = await connectSocket(ticket);
    try {
      await expect(new Promise((resolve) => socket.once('disconnect', resolve))).resolves.toBe('io server disconnect');
    } finally {
      socket.close();
    }
  });

  it('delivers an accepted fix to subscribed viewers and resynchronises on resubscribe', async () => {
    const student = await login('authz@test.dev');
    const driver = await login('d1@t.test', 'driver');
    const viewer = await connectSocket(await ticketFor(student));
    const ack = await new Promise<any>((resolve) => viewer.emit('route:subscribe', { routeId: 1 }, resolve));
    expect(ack.ok).toBe(true);
    const updates: any[] = [];
    viewer.on('bus:update', (b: any) => updates.push(b));

    const started = await call('POST', '/api/driver/trips', { ...writeAs(driver), body: {} });
    expect(started.status).toBe(201);
    const tripId = started.body.trip.id;
    const t = Date.now() - 1000;
    const r = await call('POST', `/api/driver/trips/${tripId}/telemetry`, {
      ...writeAs(driver),
      body: { seq: 1, lat: 28.6752, lng: 77.4538, accuracyM: 5, recordedAt: new Date(t).toISOString() }
    });
    expect(r.body.accepted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const fix = updates.find((b) => b.position?.lat === 28.6752);
    expect(fix).toBeDefined();
    expect(fix.busCode).toBe('B1');
    expect(fix.version).toBeGreaterThan(0);

    // A resubscribe returns the latest snapshot, which carries the highest version.
    const resync = await new Promise<any>((resolve) => viewer.emit('route:subscribe', { routeId: 1 }, resolve));
    const b1 = resync.buses.find((b: any) => b.busCode === 'B1');
    expect(b1.version).toBeGreaterThanOrEqual(fix.version);
    await call('POST', `/api/driver/trips/${tripId}/end`, { ...writeAs(driver), body: {} });
    viewer.close();
  });
});

describe('live state follows administrative changes', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let busId = 0;
  let newDriverId = 0;

  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);
    newDriverId = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('d9@t.test', 'Driver 9', 'driver', $1) RETURNING id",
      [hash]
    ))[0]!.id;
    busId = (await sql<{ id: number }>("INSERT INTO buses (code, capacity) VALUES ('B9', 30) RETURNING id"))[0]!.id;
    await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [busId]);
  });

  it('an admin fleet viewer sees an assignment and its release without reloading', async () => {
    const admin = await login('admin@t.test', 'admin');
    const viewer = await connectSocket(await ticketFor(admin));
    const ack = await new Promise<any>((resolve) => viewer.emit('fleet:subscribe', {}, resolve));
    expect(ack.ok).toBe(true);
    const updates: any[] = [];
    viewer.on('bus:update', (b: any) => updates.push(b));

    const created = await call('POST', '/api/admin/assignments', {
      ...writeAs(admin), body: { driverId: newDriverId, busId, routeId: 1 }
    });
    expect(created.status).toBe(201);
    await wait(300);
    const assigned = updates.filter((b) => b.busId === busId).at(-1);
    expect(assigned?.driverName).toBe('Driver 9');
    expect(assigned?.routeId).toBe(1);

    const ended = await call('PATCH', `/api/admin/assignments/${created.body.assignmentId}`, {
      ...writeAs(admin), body: { active: false }
    });
    expect(ended.status).toBe(200);
    await wait(300);
    expect(updates.filter((b) => b.busId === busId).at(-1)?.driverName).toBeNull();
    viewer.close();
  });

  it('students stop seeing a disabled bus in the fleet', async () => {
    const admin = await login('admin@t.test', 'admin');
    const student = await login('authz@test.dev');
    const assigned = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: newDriverId, busId, routeId: 1 } });
    expect(assigned.status).toBe(201);
    const before = await call('GET', '/api/buses', { cookie: student.cookie });
    expect(before.body.buses.some((b: any) => b.busId === busId)).toBe(true);

    const disabled = await call('PATCH', `/api/admin/buses/${busId}`, { ...writeAs(admin), body: { status: 'disabled' } });
    expect(disabled.status).toBe(200);
    const after = await call('GET', '/api/buses', { cookie: student.cookie });
    expect(after.body.buses.some((b: any) => b.busId === busId)).toBe(false);
  });

  it('students do not see an enabled bus that has no route assignment', async () => {
    const student = await login('authz@test.dev');
    const { bus } = await freshBusAndDriver('UNASSIGNED-1', 'unassigned-driver@test.dev');
    const { buses } = (await call('GET', '/api/buses', { cookie: student.cookie })).body;
    expect(buses.some((b: any) => b.busId === bus)).toBe(false);
    expect(buses.every((b: any) => b.routeId !== null)).toBe(true);
  });

  it('the student route view hides a bus whose only route is a stale live value', async () => {
    const student = await login('authz@test.dev');
    const { bus } = await freshBusAndDriver('UNASSIGNED-2', 'unassigned-driver2@test.dev');
    // bus_live names route 1, but no assignment does. The route view must not offer the bus.
    await sql('UPDATE bus_live SET route_id = 1 WHERE bus_id = $1', [bus]);
    const { buses } = (await call('GET', '/api/routes/1/live', { cookie: student.cookie })).body;
    expect(buses.some((b: any) => b.busId === bus)).toBe(false);
  });

  async function freshBusAndDriver(code: string, email: string) {
    const hash = await hashPassword(PASSWORD);
    const driver = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, $2, 'driver', $3) RETURNING id",
      [email, `Driver ${code}`, hash]
    ))[0]!.id;
    const bus = (await sql<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 30) RETURNING id', [code]))[0]!.id;
    await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [bus]);
    return { driver, bus };
  }

  it('a snapshot taken before an assignment ends cannot overwrite the newer state', async () => {
    const admin = await login('admin@t.test', 'admin');
    const { driver, bus } = await freshBusAndDriver('B11', 'd11@t.test');
    const created = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: driver, busId: bus, routeId: 1 } });
    expect(created.status).toBe(201);

    const beforeEnd = await call('GET', '/api/admin/fleet', writeAs(admin));
    const stale = beforeEnd.body.buses.find((b: any) => b.busId === bus);
    expect(stale.driverName).toBe('Driver B11');

    const ended = await call('PATCH', `/api/admin/assignments/${created.body.assignmentId}`, { ...writeAs(admin), body: { active: false } });
    expect(ended.status).toBe(200);
    const afterEnd = await call('GET', '/api/admin/fleet', writeAs(admin));
    const current = afterEnd.body.buses.find((b: any) => b.busId === bus);
    expect(current.driverName).toBeNull();
    // The version must move forward so a client that holds the older snapshot keeps the newer state.
    expect(current.version).toBeGreaterThan(stale.version);
  });

  it('disabling a driver publishes the release of a bus that has no active trip', async () => {
    const admin = await login('admin@t.test', 'admin');
    const { driver, bus } = await freshBusAndDriver('B12', 'd12@t.test');
    const created = await call('POST', '/api/admin/assignments', { ...writeAs(admin), body: { driverId: driver, busId: bus, routeId: 2 } });
    expect(created.status).toBe(201);

    const viewer = await connectSocket(await ticketFor(admin));
    const ack = await new Promise<any>((resolve) => viewer.emit('fleet:subscribe', {}, resolve));
    expect(ack.ok).toBe(true);
    const updates: any[] = [];
    viewer.on('bus:update', (b: any) => updates.push(b));

    const disabled = await call('PATCH', `/api/admin/users/${driver}`, { ...writeAs(admin), body: { status: 'disabled' } });
    expect(disabled.status).toBe(200);
    await wait(300);
    const last = updates.filter((b) => b.busId === bus).at(-1);
    expect(last).toBeDefined();
    expect(last.driverName).toBeNull();
    viewer.close();
  });
});

describe('retention', () => {
  it('purges raw telemetry past the retention window only', async () => {
    const trip = (await sql<{ id: number }>("SELECT id FROM trips WHERE status = 'ended' LIMIT 1"))[0]!.id;
    await sql(
      `INSERT INTO telemetry_samples (trip_id, seq, lat, lng, accuracy_m, recorded_at, received_at, source)
       VALUES ($1, 900, 28.6, 77.4, 5, now() - interval '10 days', now() - interval '10 days', 'production'),
              ($1, 901, 28.6, 77.4, 5, now(), now(), 'production')`,
      [trip]
    );
    const removed = await purgeExpired(db, 7);
    expect(removed.telemetry).toBeGreaterThanOrEqual(1);
    const left = await sql<{ seq: number }>('SELECT seq FROM telemetry_samples WHERE trip_id = $1 AND seq >= 900', [trip]);
    expect(left.map((r) => r.seq)).toEqual([901]);
  });
});

describe('administrator-managed password recovery', () => {
  const NEW_PASSWORD = 'brand-new-pass-2';
  let adminCookie: Session;
  let studentId = 0;
  let tempPassword = '';

  beforeAll(async () => {
    adminCookie = await login('admin@t.test', 'admin');
    const signed = await call('POST', '/api/auth/signup', {
      body: { email: 'recover.student@t.test', fullName: 'Recover Student', password: PASSWORD }
    });
    expect(signed.status).toBe(201);
    studentId = signed.body.user.id;
  });

  it('issues a temporary password and forces a change before any other API call', async () => {
    const issued = await call('POST', `/api/admin/users/${studentId}/temporary-password`, { ...writeAs(adminCookie), body: {} });
    expect(issued.status).toBe(200);
    expect(issued.body.mustChangePassword).toBe(true);
    tempPassword = issued.body.temporaryPassword;
    expect(tempPassword).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(issued.body.user.role).toBe('student');
    // Shown once: sign-in with the old password is refused, and the temporary one is accepted.
    expect((await call('POST', '/api/auth/login', { body: { email: 'recover.student@t.test', password: PASSWORD, role: 'student' } })).status).toBe(401);
    const login1 = await call('POST', '/api/auth/login', { body: { email: 'recover.student@t.test', password: tempPassword, role: 'student' } });
    expect(login1.status).toBe(200);
    expect(login1.body.mustChangePassword).toBe(true);
    const gated = await call('GET', '/api/routes', { cookie: login1.cookie });
    expect(gated.status).toBe(403);
    expect(gated.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await call('GET', '/api/auth/me', { cookie: login1.cookie })).body.mustChangePassword).toBe(true);
  });

  it('revokes every existing session of the account when a reset is issued', async () => {
    const before = await login('recover.student@t.test', 'student', tempPassword);
    const again = await call('POST', `/api/admin/users/${studentId}/temporary-password`, { ...writeAs(adminCookie), body: {} });
    expect(again.status).toBe(200);
    tempPassword = again.body.temporaryPassword;
    expect((await call('GET', '/api/auth/me', { cookie: before.cookie })).status).toBe(401);
  });

  it('change-password requires the current password and rejects reuse', async () => {
    const s = await login('recover.student@t.test', 'student', tempPassword);
    const wrong = await call('POST', '/api/auth/change-password', { ...writeAs(s), body: { currentPassword: 'not-the-one-1', newPassword: NEW_PASSWORD } });
    expect(wrong.status).toBe(401);
    const same = await call('POST', '/api/auth/change-password', { ...writeAs(s), body: { currentPassword: tempPassword, newPassword: tempPassword } });
    expect(same.status).toBe(422);
    const strict = await call('POST', '/api/auth/change-password', { ...writeAs(s), body: { currentPassword: tempPassword, newPassword: NEW_PASSWORD, extra: 1 } });
    expect(strict.status).toBe(400);
  });

  it('a successful change clears the flag, revokes other sessions and enables the account', async () => {
    const s = await login('recover.student@t.test', 'student', tempPassword);
    const other = await login('recover.student@t.test', 'student', tempPassword);
    const changed = await call('POST', '/api/auth/change-password', { ...writeAs(s), body: { currentPassword: tempPassword, newPassword: NEW_PASSWORD } });
    expect(changed.status).toBe(200);
    expect(changed.body.mustChangePassword).toBe(false);
    expect(changed.cookie).toBeDefined();
    expect((await call('GET', '/api/auth/me', { cookie: other.cookie })).status).toBe(401);
    expect((await call('GET', '/api/auth/me', { cookie: s.cookie })).status).toBe(401);
    const fresh = changed.cookie!;
    expect((await call('GET', '/api/routes', { cookie: fresh })).status).toBe(200);
    expect((await call('POST', '/api/auth/login', { body: { email: 'recover.student@t.test', password: tempPassword, role: 'student' } })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { body: { email: 'recover.student@t.test', password: NEW_PASSWORD, role: 'student' } })).status).toBe(200);
  });

  it('never stores the temporary password in clear, in audit or in the database', async () => {
    const rows = await sql<{ meta: string }>("SELECT meta::text AS meta FROM audit_events WHERE action = 'user.temporary_password_issued'");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const r of rows) expect(r.meta).not.toContain(tempPassword);
    const [u] = await sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [studentId]);
    expect(u!.password_hash.startsWith('scrypt$')).toBe(true);
    expect(u!.password_hash).not.toContain(tempPassword);
  });

  it('refuses to reset administrators, to reset yourself, and to students using the endpoint', async () => {
    const [other] = await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('second.admin@t.test', 'Second', 'admin', $1) RETURNING id",
      [await hashPassword(PASSWORD)]
    );
    const toAdmin = await call('POST', `/api/admin/users/${other!.id}/temporary-password`, { ...writeAs(adminCookie), body: {} });
    expect(toAdmin.status).toBe(403);
    expect(toAdmin.body.error.code).toBe('RESET_NOT_ALLOWED');
    const toSelf = await call('POST', `/api/admin/users/${adminId}/temporary-password`, { ...writeAs(adminCookie), body: {} });
    expect(toSelf.status).toBe(422);
    const student = await login('recover.student@t.test', 'student', NEW_PASSWORD);
    const byStudent = await call('POST', `/api/admin/users/${studentId}/temporary-password`, { ...writeAs(student), body: {} });
    expect(byStudent.status).toBe(403);
    const anonymous = await call('POST', `/api/admin/users/${studentId}/temporary-password`, { body: {} });
    expect(anonymous.status).toBe(401);
  });

  it('requires the CSRF token for an administrator reset', async () => {
    const r = await call('POST', `/api/admin/users/${studentId}/temporary-password`, { cookie: adminCookie.cookie, body: {} });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_FAILED');
  });

  it('disconnects the reset account from live sockets', async () => {
    const [d2] = await sql<{ id: number }>("SELECT id FROM users WHERE email = 'd2@t.test'");
    const drv = await login('d2@t.test', 'driver');
    const sock = await connectSocket(await ticketFor(drv));
    const dropped = new Promise<string>((resolve) => sock.on('disconnect', (reason: string) => resolve(reason)));
    const issued = await call('POST', `/api/admin/users/${d2!.id}/temporary-password`, { ...writeAs(adminCookie), body: {} });
    expect(issued.status).toBe(200);
    expect(await dropped).toBeTruthy();
    expect((await call('GET', '/api/driver/assignment', { cookie: drv.cookie })).status).toBe(401);
    sock.close();
  });
});

describe('administrator user search', () => {
  let admin: Session;
  let student: Session;
  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('qfrag.rider@t.test', 'Quartz Fragment Rider', 'student', $1)",
      [hash]
    );
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('zz-mailfrag@t.test', 'Plain Name', 'driver', $1)",
      [hash]
    );
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('wild@t.test', 'Wild Card Ok_test', 'student', $1)",
      [hash]
    );
    admin = await login('admin@t.test', 'admin');
    student = await login('authz@test.dev');
  });

  const emails = (body: any): string[] => body.items.map((u: { email: string }) => u.email);

  it('matches a name fragment case-insensitively', async () => {
    const r = await call('GET', '/api/admin/users?q=quartz%20FRAG', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(emails(r.body)).toEqual(['qfrag.rider@t.test']);
    expect(r.body.total).toBe(1);
  });

  it('matches an email fragment', async () => {
    const r = await call('GET', '/api/admin/users?q=mailfrag', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(emails(r.body)).toEqual(['zz-mailfrag@t.test']);
  });

  it('treats a literal percent sign in the query as text, not a wildcard', async () => {
    // No fixture name or email contains %, so an unescaped wildcard would return every user.
    const r = await call('GET', '/api/admin/users?q=%25', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
    expect(r.body.total).toBe(0);
  });

  it('treats underscore and backslash in the query as literal characters', async () => {
    // Unescaped, "_" would match any single character and return every user in the fixture set.
    const underscore = await call('GET', '/api/admin/users?q=_', { cookie: admin.cookie });
    expect(emails(underscore.body)).toEqual(['wild@t.test']);
    const backslash = await call('GET', '/api/admin/users?q=%5C', { cookie: admin.cookie });
    expect(backslash.status).toBe(200);
    expect(backslash.body.items).toEqual([]);
  });

  it('keeps the role filter when a search is applied', async () => {
    const r = await call('GET', '/api/admin/users?q=mailfrag&role=student', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
  });

  it('treats an empty query as no filter and rejects an overlong one', async () => {
    const all = await call('GET', '/api/admin/users?q=', { cookie: admin.cookie });
    const none = await call('GET', '/api/admin/users', { cookie: admin.cookie });
    expect(all.body.total).toBe(none.body.total);
    const tooLong = await call('GET', `/api/admin/users?q=${'a'.repeat(101)}`, { cookie: admin.cookie });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('refuses the search to students and anonymous callers', async () => {
    expect((await call('GET', '/api/admin/users?q=quartz')).status).toBe(401);
    expect((await call('GET', '/api/admin/users?q=quartz', { cookie: student.cookie })).status).toBe(403);
  });
});

describe('dashboard statistics', () => {
  let admin: Session;
  let student: Session;
  beforeAll(async () => {
    admin = await login('admin@t.test', 'admin');
    student = await login('authz@test.dev');
  });

  it('returns counts that match the database, derived from the tables', async () => {
    const r = await call('GET', '/api/admin/stats', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    const [expected] = await sql<{ buses: number; routes: number; drivers: number; users: number; active_trips: number }>(
      `SELECT (SELECT count(*)::int FROM buses) AS buses,
              (SELECT count(*)::int FROM routes) AS routes,
              (SELECT count(*)::int FROM users WHERE role = 'driver') AS drivers,
              (SELECT count(*)::int FROM users) AS users,
              (SELECT count(*)::int FROM trips WHERE status = 'active') AS active_trips`
    );
    expect(r.body).toMatchObject({
      buses: expected!.buses,
      routes: expected!.routes,
      drivers: expected!.drivers,
      users: expected!.users,
      activeTrips: expected!.active_trips
    });
    expect(Number.isNaN(Date.parse(r.body.serverTime))).toBe(false);
  });

  it('counts disabled records in totals so they match the management pages', async () => {
    const before = (await call('GET', '/api/admin/stats', { cookie: admin.cookie })).body;
    const created = await call('POST', '/api/admin/buses', { ...writeAs(admin), body: { code: 'STAT-1', capacity: 20 } });
    expect(created.status).toBe(201);
    const disabled = await call('PATCH', `/api/admin/buses/${created.body.bus.id}`, { ...writeAs(admin), body: { status: 'disabled' } });
    expect(disabled.status).toBe(200);
    const after = (await call('GET', '/api/admin/stats', { cookie: admin.cookie })).body;
    expect(after.buses).toBe(before.buses + 1);
    expect(after.activeTrips).toBe(before.activeTrips);
  });

  it('refuses the statistics to students and anonymous callers', async () => {
    expect((await call('GET', '/api/admin/stats')).status).toBe(401);
    expect((await call('GET', '/api/admin/stats', { cookie: student.cookie })).status).toBe(403);
  });
});

describe('administrator reports', () => {
  const TOP_KEYS = ['windowDays', 'generatedAt', 'fleet', 'trips', 'routes', 'drivers', 'incidents', 'announcements', 'telemetry'];
  const FLEET_KEYS = ['totalBuses', 'activeBuses', 'disabledBuses', 'busesWithFixInWindow', 'busesOnTripNow', 'gpsAvailabilityPct'];
  const TRIP_KEYS = ['active', 'ended', 'startedInWindow', 'completedInWindow', 'averageCompletedMinutes', 'byDay'];
  const ROUTE_KEYS = ['routeId', 'routeCode', 'routeName', 'status', 'tripsInWindow', 'completedTripsInWindow', 'activeAssignments'];
  const DRIVER_KEYS = ['driverId', 'fullName', 'status', 'tripsInWindow', 'lastTripStartedAt'];
  const INCIDENT_KEYS = ['open', 'resolved', 'inWindow', 'byType'];
  const ANNOUNCEMENT_KEYS = ['published', 'unpublished', 'createdInWindow'];
  const TELEMETRY_KEYS = ['acceptedSamplesLast24h', 'retentionDays'];
  let admin: Session;
  let student: Session;
  let driver: Session;

  beforeAll(async () => {
    admin = await login('admin@t.test', 'admin');
    student = await login('authz@test.dev');
    driver = await login('d1@t.test', 'driver');
    // One incident so the byType count is non-zero. Removed again in afterAll.
    await sql("INSERT INTO incidents (type, bus_id, reported_by, note) SELECT 'DELAY', b.id, $1, 'reports test' FROM buses b WHERE b.code = 'B2'", [driverId]);
  });

  afterAll(async () => {
    await sql("DELETE FROM incidents WHERE note = 'reports test'");
  });

  it('returns the documented shape with a 30-day default window', async () => {
    const r = await call('GET', '/api/admin/reports', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual([...TOP_KEYS].sort());
    expect(r.body.windowDays).toBe(30);
    expect(Number.isNaN(Date.parse(r.body.generatedAt))).toBe(false);
    expect(Object.keys(r.body.fleet).sort()).toEqual([...FLEET_KEYS].sort());
    expect(Object.keys(r.body.trips).sort()).toEqual([...TRIP_KEYS].sort());
    expect(r.body.trips.byDay).toHaveLength(30);
    expect(Object.keys(r.body.trips.byDay[0]).sort()).toEqual(['day', 'ended', 'started']);
    expect(Object.keys(r.body.incidents).sort()).toEqual([...INCIDENT_KEYS].sort());
    expect(Object.keys(r.body.announcements).sort()).toEqual([...ANNOUNCEMENT_KEYS].sort());
    expect(Object.keys(r.body.telemetry).sort()).toEqual([...TELEMETRY_KEYS].sort());
    for (const route of r.body.routes) expect(Object.keys(route).sort()).toEqual([...ROUTE_KEYS].sort());
    for (const d of r.body.drivers) expect(Object.keys(d).sort()).toEqual([...DRIVER_KEYS].sort());
  });

  it('honours days and rejects out-of-range or malformed values', async () => {
    const seven = await call('GET', '/api/admin/reports?days=7', { cookie: admin.cookie });
    expect(seven.status).toBe(200);
    expect(seven.body.windowDays).toBe(7);
    expect(seven.body.trips.byDay).toHaveLength(7);
    const ninety = await call('GET', '/api/admin/reports?days=90', { cookie: admin.cookie });
    expect(ninety.status).toBe(200);
    expect(ninety.body.trips.byDay).toHaveLength(90);
    for (const bad of ['0', '91', 'abc', '7.5', '']) {
      const r = await call('GET', `/api/admin/reports?days=${bad}`, { cookie: admin.cookie });
      expect(r.status, `days=${bad}`).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('agrees with figures computed directly from the tables', async () => {
    const r = await call('GET', '/api/admin/reports', { cookie: admin.cookie });
    expect(r.status).toBe(200);
    const [e] = await sql(
      `SELECT (SELECT count(*)::int FROM buses) AS total_buses,
              (SELECT count(*)::int FROM buses WHERE status = 'active') AS active_buses,
              (SELECT count(*)::int FROM buses WHERE status = 'disabled') AS disabled_buses,
              (SELECT count(*)::int FROM bus_live WHERE trip_active) AS on_trip,
              (SELECT round((100.0 * count(*) FILTER (WHERE b.status = 'active' AND l.received_at >= now() - ($1::float8 * interval '1 second')))
                       / NULLIF(count(*) FILTER (WHERE b.status = 'active'), 0), 1)::float8
                 FROM buses b LEFT JOIN bus_live l ON l.bus_id = b.id) AS gps_pct,
              (SELECT count(*)::int FROM bus_live WHERE received_at >= w.start) AS fix_in_window,
              (SELECT count(*)::int FROM trips WHERE status = 'active') AS active_trips,
              (SELECT count(*)::int FROM trips WHERE status = 'ended') AS ended_trips,
              (SELECT count(*)::int FROM trips WHERE started_at >= w.start) AS started,
              (SELECT count(*)::int FROM trips WHERE status = 'ended' AND ended_at >= w.start) AS completed,
              (SELECT round((avg(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)
                       FILTER (WHERE status = 'ended' AND ended_at >= w.start))::numeric, 1)::float8 FROM trips) AS avg_minutes,
              (SELECT count(*)::int FROM routes) AS routes,
              (SELECT count(*)::int FROM users WHERE role = 'driver') AS drivers,
              (SELECT count(*)::int FROM incidents WHERE status = 'open') AS open_incidents,
              (SELECT count(*)::int FROM incidents WHERE status = 'resolved') AS resolved_incidents,
              (SELECT count(*)::int FROM incidents WHERE created_at >= w.start) AS incidents_in_window,
              (SELECT count(*)::int FROM announcements WHERE published) AS published,
              (SELECT count(*)::int FROM announcements WHERE NOT published) AS unpublished,
              (SELECT count(*)::int FROM announcements WHERE created_at >= w.start) AS announcements_in_window,
              (SELECT count(*)::int FROM telemetry_samples WHERE received_at >= now() - interval '24 hours') AS samples_24h,
              to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS today
         FROM (SELECT (((now() AT TIME ZONE 'Asia/Kolkata')::date - 29)::timestamp AT TIME ZONE 'Asia/Kolkata') AS start) w`,
      [config.thresholds.staleAfterS]
    );
    expect(r.body.fleet).toEqual({
      totalBuses: e!.total_buses,
      activeBuses: e!.active_buses,
      disabledBuses: e!.disabled_buses,
      busesWithFixInWindow: e!.fix_in_window,
      busesOnTripNow: e!.on_trip,
      gpsAvailabilityPct: e!.gps_pct
    });
    expect(r.body.trips).toMatchObject({
      active: e!.active_trips,
      ended: e!.ended_trips,
      startedInWindow: e!.started,
      completedInWindow: e!.completed,
      averageCompletedMinutes: e!.avg_minutes
    });
    // Zero-filled calendar days: the series ends today (Asia/Kolkata) and steps by exactly one day.
    const days: { day: string; started: number; ended: number }[] = r.body.trips.byDay;
    expect(days.at(-1)!.day).toBe(e!.today);
    for (let i = 1; i < days.length; i++) {
      expect(Date.parse(`${days[i]!.day}T00:00:00Z`) - Date.parse(`${days[i - 1]!.day}T00:00:00Z`)).toBe(86_400_000);
    }
    expect(days.reduce((n, d) => n + d.started, 0)).toBe(e!.started);
    expect(days.reduce((n, d) => n + d.ended, 0)).toBe(e!.completed);
    expect(r.body.routes).toHaveLength(e!.routes);
    expect(r.body.drivers).toHaveLength(e!.drivers);
    expect(r.body.incidents.open).toBe(e!.open_incidents);
    expect(r.body.incidents.resolved).toBe(e!.resolved_incidents);
    expect(r.body.incidents.inWindow).toBe(e!.incidents_in_window);
    expect(r.body.incidents.byType.map((t: { type: string }) => t.type)).toEqual(['BREAKDOWN', 'MEDICAL', 'ACCIDENT', 'DELAY', 'OTHER']);
    expect(r.body.incidents.byType.reduce((n: number, t: { count: number }) => n + t.count, 0)).toBe(e!.incidents_in_window);
    expect(r.body.incidents.byType.find((t: { type: string }) => t.type === 'DELAY').count).toBeGreaterThanOrEqual(1);
    expect(r.body.announcements).toEqual({ published: e!.published, unpublished: e!.unpublished, createdInWindow: e!.announcements_in_window });
    expect(r.body.telemetry).toEqual({ acceptedSamplesLast24h: e!.samples_24h, retentionDays: config.telemetryRetentionDays });
    expect(r.body.telemetry.retentionDays).toBe(7);
  });

  it('reports gpsAvailabilityPct as null when no bus is active, and as a percentage otherwise', async () => {
    const saved = await sql<{ id: number; status: string }>('SELECT id, status FROM buses');
    try {
      await sql("UPDATE buses SET status = 'disabled'");
      const none = await call('GET', '/api/admin/reports', { cookie: admin.cookie });
      expect(none.body.fleet.activeBuses).toBe(0);
      expect(none.body.fleet.gpsAvailabilityPct).toBeNull();
    } finally {
      for (const b of saved) await sql('UPDATE buses SET status = $2 WHERE id = $1', [b.id, b.status]);
    }
    const r = await call('GET', '/api/admin/reports', { cookie: admin.cookie });
    const pct = r.body.fleet.gpsAvailabilityPct;
    expect(pct === null || (pct >= 0 && pct <= 100)).toBe(true);
    expect(r.body.fleet.activeBuses).toBeGreaterThan(0);
    expect(pct).not.toBeNull();
  });

  it('is limited to administrators', async () => {
    expect((await call('GET', '/api/admin/reports')).status).toBe(401);
    expect((await call('GET', '/api/admin/reports', { cookie: student.cookie })).status).toBe(403);
    expect((await call('GET', '/api/admin/reports', { cookie: driver.cookie })).status).toBe(403);
  });

  it('returns no email address, password hash or session token', async () => {
    const r = await call('GET', '/api/admin/reports', { cookie: admin.cookie });
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('@');
    expect(text).not.toMatch(/password/i);
    expect(text).not.toMatch(/token/i);
    for (const d of r.body.drivers) expect(d).not.toHaveProperty('email');
  });
});

describe('pagination', () => {
  let admin: Session;
  beforeAll(async () => {
    admin = await login('admin@t.test', 'admin');
  });

  it('pages buses with a stable order, a total and clamped limits', async () => {
    const [{ n }] = await sql<{ n: number }>('SELECT count(*)::int AS n FROM buses');
    const first = await call('GET', '/api/admin/buses?limit=1&offset=0', { cookie: admin.cookie });
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.total).toBe(n);
    expect(first.body.items[0]).not.toHaveProperty('total');
    const second = await call('GET', '/api/admin/buses?limit=1&offset=1', { cookie: admin.cookie });
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    const clamped = await call('GET', '/api/admin/buses?limit=100000', { cookie: admin.cookie });
    expect(clamped.body.limit).toBe(100);
    const negative = await call('GET', '/api/admin/buses?offset=-5', { cookie: admin.cookie });
    expect(negative.body.offset).toBe(0);
    const past = await call('GET', '/api/admin/buses?offset=100000', { cookie: admin.cookie });
    expect(past.status).toBe(200);
    expect(past.body.items).toEqual([]);
    expect(past.body.total).toBe(0);
  });

  it('pages routes, with total counting only the visible routes', async () => {
    const [{ n }] = await sql<{ n: number }>('SELECT count(*)::int AS n FROM routes');
    const r = await call('GET', '/api/admin/routes?limit=1', { cookie: admin.cookie });
    expect(r.body.routes).toHaveLength(1);
    expect(r.body.total).toBe(n);
    expect(r.body.routes[0].stops.length).toBe(3);
  });

  it('pages incidents, trips and announcements', async () => {
    for (const path of ['/api/admin/incidents?limit=5', '/api/admin/trips?limit=5', '/api/admin/announcements?limit=5', '/api/admin/assignments?limit=5']) {
      const r = await call('GET', path, { cookie: admin.cookie });
      expect(r.status).toBe(200);
      expect(r.body).toEqual(expect.objectContaining({ items: expect.any(Array), total: expect.any(Number), limit: 5, offset: 0 }));
    }
  });
});

describe('API rate limit', () => {
  it('gives each proxied client address its own budget, and ignores a forged address without the proxy key', async () => {
    // Regression for the e2e sign-in failure: one shared address exhausted the whole suite's budget (429 on sign-in).
    // The proxy supplies each real client address under the key. Without the key, the header must be ignored.
    const tight = createApp({
      config,
      db,
      hub,
      limits: { apiPerMinuteIp: 3, loginPerIp: 10_000, signupPerIp: 10_000 }
    });
    const srv = createServer(tight);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const proxied = (ip: string) =>
      fetch(`${url}/api/config`, { headers: { origin: ORIGIN, 'x-campusbus-proxy-key': proxyKey, 'x-campusbus-client-ip': ip } });
    const forged = (ip: string) => fetch(`${url}/api/config`, { headers: { origin: ORIGIN, 'x-campusbus-client-ip': ip } });
    try {
      for (let i = 0; i < 3; i++) expect((await proxied('203.0.113.10')).status).toBe(200);
      expect((await proxied('203.0.113.10')).status).toBe(429);
      // A second real client behind the proxy still has its full budget.
      expect((await proxied('203.0.113.11')).status).toBe(200);
      // Without the proxy key, every forged address counts against the socket's own address, so rotating the header does not help.
      expect((await forged('198.51.100.1')).status).toBe(200);
      expect((await forged('198.51.100.2')).status).toBe(200);
      expect((await forged('198.51.100.3')).status).toBe(200);
      expect((await forged('198.51.100.4')).status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('limits every API route per address and exempts health and readiness', async () => {
    const tightHub = hub;
    const tight = createApp({
      config,
      db,
      hub: tightHub,
      limits: { apiPerMinuteIp: 3, loginPerIp: 10_000, signupPerIp: 10_000 }
    });
    const srv = createServer(tight);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await fetch(`${url}/api/config`, { headers: { origin: ORIGIN } })).status);
      expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
      expect(codes[3]).toBe(429);
      const body = await (await fetch(`${url}/api/config`, { headers: { origin: ORIGIN } })).json();
      expect(body.error.code).toBe('RATE_LIMITED');
      for (let i = 0; i < 5; i++) expect((await fetch(`${url}/api/health`)).status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('driver trip history', () => {
  let studentCookie = '';
  let d1Session: Session;
  let d1Id = 0;

  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('history.student@t.test', 'History Student', 'student', $1) ON CONFLICT (email) DO NOTHING",
      [hash]
    );
    studentCookie = (await login('history.student@t.test', 'student')).cookie;
    d1Session = await login('d1@t.test', 'driver');
    [{ id: d1Id }] = await sql<{ id: number }>("SELECT id FROM users WHERE email = 'd1@t.test'");
  });

  it('returns only the signed-in driver\'s own trips, newest first, with an accurate total', async () => {
    const res = await call('GET', '/api/driver/trips?limit=50', { cookie: d1Session.cookie });
    expect(res.status).toBe(200);
    const ids: number[] = res.body.items.map((t: { id: number }) => t.id);
    if (ids.length > 0) {
      const owned = await sql<{ id: number }>('SELECT id FROM trips WHERE driver_id = $1 AND id = ANY($2::bigint[])', [d1Id, ids]);
      expect(owned).toHaveLength(ids.length);
    }
    const times: number[] = res.body.items.map((t: { startedAt: string }) => Date.parse(t.startedAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const [{ n }] = await sql<{ n: number }>('SELECT count(*)::int AS n FROM trips WHERE driver_id = $1', [d1Id]);
    expect(res.body.total).toBe(n);
    for (const t of res.body.items) {
      expect(Object.keys(t).sort()).toEqual(
        ['busCode', 'endedAt', 'id', 'nextStopIndex', 'routeCode', 'routeName', 'source', 'startedAt', 'status'].sort()
      );
      expect(t).not.toHaveProperty('lat');
      expect(t).not.toHaveProperty('lng');
    }
  });

  it('filters by status and rejects unknown filters', async () => {
    const ended = await call('GET', '/api/driver/trips?status=ended&limit=50', { cookie: d1Session.cookie });
    expect(ended.status).toBe(200);
    expect(ended.body.items.every((t: { status: string }) => t.status === 'ended')).toBe(true);
    const bogus = await call('GET', '/api/driver/trips?status=paused', { cookie: d1Session.cookie });
    expect(bogus.status).toBe(400);
    expect(bogus.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('refuses students and anonymous callers', async () => {
    expect((await call('GET', '/api/driver/trips', { cookie: studentCookie })).status).toBe(403);
    expect((await call('GET', '/api/driver/trips')).status).toBe(401);
  });
});

describe('driver route privacy', () => {
  it('isolates driver snapshots and socket updates for buses on the same route', async () => {
    const passwordHash = await hashPassword(PASSWORD);
    const [route] = await sql<{ id: number }>("INSERT INTO routes (code, name) VALUES ('DRIVER-SCOPE', 'Driver scope') RETURNING id");
    for (const [index, lat] of [28.6692, 28.6730].entries()) {
      await sql('INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, 77.4538)',
        [route!.id, index, `Scope stop ${index}`, lat]);
    }
    const sessions: { session: Session; busId: number; tripId: number }[] = [];
    for (const index of [1, 2]) {
      const email = `scope-driver${index}@t.test`;
      const [user] = await sql<{ id: number }>("INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, 'Scope driver', 'driver', $2) RETURNING id", [email, passwordHash]);
      const [bus] = await sql<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 40) RETURNING id', [`SCOPE-${index}`]);
      await sql('INSERT INTO bus_live (bus_id, route_id) VALUES ($1, $2)', [bus!.id, route!.id]);
      await sql('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3)', [user!.id, bus!.id, route!.id]);
      const session = await login(email, 'driver');
      const trip = await call('POST', '/api/driver/trips', { ...writeAs(session), body: { source: 'production' } });
      expect(trip.status).toBe(201);
      sessions.push({ session, busId: bus!.id, tripId: trip.body.trip.id });
    }
    const [own, other] = sessions;
    const snapshot = await call('GET', `/api/routes/${route!.id}/live`, { cookie: own!.session.cookie });
    expect(snapshot.body.buses.map((bus: { busId: number }) => bus.busId)).toEqual([own!.busId]);
    expect((await call('GET', '/api/routes/1/live', { cookie: own!.session.cookie })).status).toBe(404);
    const socket = await connectSocket(await ticketFor(own!.session));
    try {
      const ack = await socket.timeout(2000).emitWithAck('route:subscribe', { routeId: route!.id });
      expect(ack.buses.map((bus: { busId: number }) => bus.busId)).toEqual([own!.busId]);
      expect((await socket.timeout(2000).emitWithAck('route:subscribe', { routeId: 1 })).error.code).toBe('NOT_FOUND');
      const firstUpdate = new Promise<number>((resolve) => socket.once('bus:update', (bus) => resolve(bus.busId)));
      for (const view of [other!, own!]) {
        const accepted = await call('POST', `/api/driver/trips/${view.tripId}/telemetry`, {
          ...writeAs(view.session), body: { seq: 1, lat: 28.6692, lng: 77.4538, accuracyM: 6, recordedAt: new Date().toISOString() }
        });
        expect(accepted.body.accepted).toBe(true);
      }
      await expect(firstUpdate).resolves.toBe(own!.busId);
    } finally {
      socket.close();
      for (const view of sessions) await call('POST', `/api/driver/trips/${view.tripId}/end`, { ...writeAs(view.session), body: {} });
    }
  });
});


describe('college boundaries', () => {
  it('binds a single-use enrollment to its institution and scopes reads, writes and sockets', async () => {
    const college = await db.query("INSERT INTO colleges (slug, name) VALUES ('second-test', 'Second test college') RETURNING id");
    const collegeId = Number(college.rows[0].id);
    await runtime.provisionCollege(collegeId);
    const second = collegeDb(db, collegeId);
    await second.query("INSERT INTO users (email, full_name, role, password_hash) VALUES ('other-admin@t.test', 'Second Admin', 'admin', $1)", [await hashPassword(PASSWORD)]);
    const otherAdmin = await login('other-admin@t.test', 'admin');
    const campusAdmin = await login('admin@t.test', 'admin');
    const otherRoute = await call('POST', '/api/admin/routes', { ...writeAs(otherAdmin), body: { code: 'SECOND', name: 'Second college route' } });
    expect(otherRoute.status).toBe(201);
    const id = otherRoute.body.route.id;
    expect((await call('GET', `/api/routes/${id}`, writeAs(campusAdmin))).status).toBe(404);
    expect((await call('PATCH', `/api/admin/routes/${id}`, { ...writeAs(campusAdmin), body: { name: 'Foreign edit' } })).status).toBe(404);
    await expect(second.query(
      "INSERT INTO routes (code, name, college_id) SELECT 'FOREIGN', 'Foreign route', id FROM public.colleges WHERE slug = 'existing-campus'"
    )).rejects.toMatchObject({ code: '44000' });
    const invite = await call('POST', '/api/admin/student-invitations', { ...writeAs(otherAdmin), body: { email: 'other-student@t.test' } });
    expect(invite.status).toBe(201);
    const body = { fullName: 'Other Student', email: 'other-student@t.test', password: PASSWORD, invitation: invite.body.invitation };
    expect((await call('POST', '/api/auth/signup', { body: { ...body, email: 'wrong@t.test' } })).status).toBe(400);
    expect((await call('POST', '/api/auth/signup', { body })).status).toBe(201);
    expect((await call('POST', '/api/auth/signup', { body })).status).toBe(400);
    const otherStudent = await login(body.email);
    const campusTrip = await db.query<{ id: number }>('SELECT trip_id AS id FROM chat_members ORDER BY trip_id LIMIT 1');
    const tripId = campusTrip.rows[0]!.id;
    expect((await call('PUT', `/api/chat/${tripId}/membership`, writeAs(otherStudent))).status).toBe(404);
    expect((await call('GET', `/api/chat/${tripId}/messages`, writeAs(otherStudent))).status).toBe(404);
    const studentSocket = await connectSocket(await ticketFor(otherStudent));
    try {
      expect(await studentSocket.timeout(2000).emitWithAck('chat:subscribe', { tripId })).toEqual({ ok: false });
    } finally {
      studentSocket.close();
    }
    const toggles = { trips: false, service: true, announcements: false, chat: false };
    expect((await call('PUT', '/api/notifications/preferences', { ...writeAs(otherStudent), body: toggles })).status).toBe(200);
    const otherDevice = await login(body.email);
    expect((await call('GET', '/api/notifications/preferences', writeAs(otherDevice))).body.preferences).toEqual(toggles);
    expect((await call('GET', '/api/notifications', writeAs(otherDevice))).body.items).toEqual([]);
    const catalog = await call('GET', '/api/buses', writeAs(otherStudent));
    expect(catalog.body.buses).toEqual([]);
    expect((await call('PUT', '/api/boarding-preference', { ...writeAs(otherStudent), body: { routeId: id, stopId: null } })).status).toBe(204);
    expect((await call('GET', '/api/boarding-preference', writeAs(otherStudent))).body.preference).toEqual({ routeId: id, stopId: null });
    const routes = await call('GET', '/api/routes', writeAs(otherStudent));
    expect(routes.body.routes.map((route: { id: number }) => route.id)).toEqual([id]);
    expect((await call('PUT', `/api/saved-routes/${id}`, writeAs(otherStudent))).status).toBe(204);
    expect((await call('PUT', `/api/saved-routes/${id}`, writeAs(otherStudent))).status).toBe(204);
    expect((await call('GET', '/api/saved-routes', writeAs(otherStudent))).body.routeIds).toEqual([id]);
    expect((await call('DELETE', `/api/saved-routes/${id}`, writeAs(otherStudent))).status).toBe(204);
    expect((await call('GET', '/api/saved-routes', writeAs(otherStudent))).body.routeIds).toEqual([]);
    const socket = await connectSocket(await ticketFor(campusAdmin));
    try {
      const result = await socket.timeout(2000).emitWithAck('route:subscribe', { routeId: id });
      expect(result).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    } finally {
      socket.close();
    }
  });
});

describe('platform administration (Option A)', () => {
  const OWNER = 'owner@t.test';
  const OTHER = 'other@t.test';
  const STUDENT = 'owner-student@t.test';
  const cliEnv = () => ({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  const cli = (argv: string[], password = PASSWORD) => platformAdmin(argv, cliEnv(), { readPassword: async () => password });
  const passwordStep = (email: string, password = PASSWORD, enrollmentToken?: string) =>
    call('POST', '/api/super-admin/login', { body: { email, password, ...(enrollmentToken ? { enrollmentToken } : {}) } });
  /** Operator step: the CLI issues a one-time enrollment code, and the test reads it from the CLI output. */
  const enrollmentCode = async (email: string) => (await cli(['enroll-authorize', '--email', email, '--confirm', email])).split('\n')[1]!.trim();
  /**
   * Runs a negative-path check against a temporary administrator with no authenticator, so that refusals do
   * not spend the owner's per-account sign-in budget. The grant is revoked afterwards.
   */
  async function withProbeAdmin(fn: (email: string) => Promise<void>): Promise<void> {
    const PROBE = 'probe@t.test';
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) SELECT $1, 'Probe admin', 'admin', password_hash, college_id FROM users WHERE id = $2 ON CONFLICT (email) DO NOTHING",
      [PROBE, otherId]
    );
    await cli(['grant', '--email', PROBE]);
    try {
      await fn(PROBE);
    } finally {
      await cli(['revoke', '--email', PROBE, '--confirm', PROBE]);
    }
  }
  const secondFactor = (challenge: string, code: string) => call('POST', '/api/super-admin/login/mfa', { body: { challenge, code } });
  // The in-process API uses Date, but HTTP and PostgreSQL timers must keep running.
  async function secondFactorAtStep(challenge: string, code: string, step: number): Promise<Res> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((step + 0.5) * TOTP_STEP_S * 1000);
    try {
      return await secondFactor(challenge, code);
    } finally {
      vi.useRealTimers();
    }
  }
  const tokenOf = (cookie: string | undefined) => decodeURIComponent((cookie ?? '').split('=')[1] ?? '');
  const userIdOf = async (email: string) => (await sql<{ id: number }>('SELECT id FROM users WHERE email = $1', [email]))[0]!.id;

  /** Test shortcut for authorization tests only: issues a platform session directly. MFA is tested on its own below. */
  async function platformSession(email: string): Promise<{ cookie: string; csrf: string }> {
    const id = await userIdOf(email);
    const s = await createPlatformSession(db, id, new Date());
    return { cookie: `${SESSION_COOKIE}=${s.token}`, csrf: s.csrfToken };
  }

  async function collegeSessionAfterSwitch() {
    const switched = await call('POST', '/api/super-admin/switch-to-college', writeAs(await platformSession(OWNER)));
    expect(switched.status).toBe(200);
    return { cookie: switched.cookie!, csrf: switched.body.csrfToken };
  }

  /** The current code for a secret, optionally offset by whole steps. */
  const codeFor = (secret: Buffer, offset = 0) => totpAt(secret, stepAt(Date.now()) + offset);
  const secretFromEnrollment = (manualKey: string) => base32Decode(manualKey);

  let ownerId = 0;
  let otherId = 0;
  let ownerHashBefore = '';
  let ownerSecret = Buffer.alloc(0);
  let enrollmentStep = 0;
  let enrollmentTotp = '';

  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);
    const college = (await sql<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'"))[0]!.id;
    ownerId = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, 'Owner', 'admin', $2, $3) RETURNING id",
      [OWNER, hash, college]
    ))[0]!.id;
    otherId = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, 'Other admin', 'admin', $2, $3) RETURNING id",
      [OTHER, hash, college]
    ))[0]!.id;
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, 'Owner student', 'student', $2, $3)",
      [STUDENT, hash, college]
    );
    await sql(
      "INSERT INTO announcements (title, body, created_by, college_id) VALUES ('Owner notice', 'Historical record', $1, $2)",
      [ownerId, college]
    );
    ownerHashBefore = (await sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [ownerId]))[0]!.password_hash;
  });

  it('keeps ordinary College Admin sign-in working, in college scope only', async () => {
    const s = await login(OWNER, 'admin');
    const me = await call('GET', '/api/auth/me', { cookie: s.cookie });
    expect(me.body.scope).toBe('college');
    expect(me.body.platformAccess).toBe(false);
    expect((await call('GET', '/api/admin/stats', { cookie: s.cookie })).status).toBe(200);
    const overview = await call('GET', '/api/super-admin/overview', { cookie: s.cookie });
    expect(overview.status).toBe(403);
    expect(overview.body.error.code).toBe('FORBIDDEN_SCOPE');
  });

  it('refuses platform sign-in before any grant exists, even with the right password', async () => {
    const r = await passwordStep(OWNER);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('refuses a grant with the wrong password and changes nothing', async () => {
    await expect(cli(['grant', '--email', OWNER], 'wrong-password-123')).rejects.toThrow(/does not match/);
    expect(await sql('SELECT count(*)::int AS n FROM platform_admins')).toEqual([{ n: 0 }]);
  });

  it('refuses to grant platform access to a student account', async () => {
    await expect(cli(['grant', '--email', STUDENT])).rejects.toThrow(/Only a college administrator/);
    expect(await sql('SELECT count(*)::int AS n FROM platform_admins')).toEqual([{ n: 0 }]);
  });

  it('grants access with the verified password, signs out old sessions, keeps the hash, and audits with no college', async () => {
    const before = await login(OWNER, 'admin');
    expect(await cli(['grant', '--email', OWNER])).toMatch(/granted/);
    expect((await call('GET', '/api/auth/me', { cookie: before.cookie })).status).toBe(401);
    const hash = await sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [ownerId]);
    expect(hash[0]!.password_hash).toBe(ownerHashBefore);
    const audit = await sql<{ college_id: number | null; meta: unknown }>(
      "SELECT college_id, meta FROM audit_events WHERE action = 'platform_admin.granted'"
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.college_id).toBeNull();
    expect(JSON.stringify(audit[0]!.meta)).not.toMatch(/password|hash|token/i);
    expect(await cli(['grant', '--email', OWNER])).toMatch(/already has active platform access/);
  });

  it('refuses to start enrollment from a password alone, and creates no challenge, factor or session', async () => {
    await withProbeAdmin(async (probe) => {
      const probeId = await userIdOf(probe);
      const r = await passwordStep(probe);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
      expect(r.body.mfa).toBeUndefined();
      expect(r.cookie).toBeUndefined();
      expect(await sql('SELECT count(*)::int AS n FROM platform_mfa_factors WHERE user_id = $1', [probeId])).toEqual([{ n: 0 }]);
      expect(await sql('SELECT count(*)::int AS n FROM platform_mfa_challenges WHERE user_id = $1', [probeId])).toEqual([{ n: 0 }]);
      expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'platform.enrollment_refused' AND entity_id = $1", [String(probeId)])).toEqual([{ n: 1 }]);
    });
  });

  it('refuses a made-up or malformed enrollment code, even with the right password', async () => {
    await withProbeAdmin(async (probe) => {
      expect((await passwordStep(probe, PASSWORD, 'A'.repeat(43))).body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
      expect((await passwordStep(probe, PASSWORD, 'too-short')).status).toBe(400);
      expect(await sql('SELECT count(*)::int AS n FROM platform_mfa_factors WHERE user_id = $1', [await userIdOf(probe)])).toEqual([{ n: 0 }]);
    });
  });

  it('a correct password and an operator-issued code start enrollment, with no session until the authenticator is verified', async () => {
    const wrong = await passwordStep(OWNER, 'wrong-password-123', await enrollmentCode(OWNER));
    expect(wrong.status).toBe(401);
    const r = await call('POST', '/api/auth/login', {
      body: { email: `  ${OWNER.toUpperCase()}  `, password: PASSWORD, role: 'admin', enrollmentToken: await enrollmentCode(OWNER) }
    });
    expect(r.status).toBe(200);
    expect(r.cookie).toBeUndefined();
    expect(r.body.scope).toBeUndefined();
    expect(r.body.mfa.purpose).toBe('enroll');
    expect(r.body.mfa.enrollment.manualKey).toMatch(/^[A-Z2-7]{32}$/);
    expect(r.body.mfa.enrollment.otpauthUri).toMatch(/^otpauth:\/\/totp\/CampusBus%3Aowner%40t\.test\?/);
    expect(await sql("SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND scope = 'platform'", [ownerId])).toEqual([{ n: 0 }]);
    ownerSecret = secretFromEnrollment(r.body.mfa.enrollment.manualKey);
    // Keep the challenge for the enrollment test below.
    (globalThis as { __enrollChallenge?: string }).__enrollChallenge = r.body.mfa.challenge;
  });

  it('completes enrollment with a valid code, returns recovery codes once, and issues the platform session', async () => {
    const challenge = (globalThis as { __enrollChallenge?: string }).__enrollChallenge!;
    const bad = await secondFactor(challenge, codeFor(ownerSecret, 10));
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_CODE');
    expect(bad.body.error.details.attemptsLeft).toBe(4);

    enrollmentStep = stepAt(Date.now());
    enrollmentTotp = totpAt(ownerSecret, enrollmentStep);
    const ok = await secondFactorAtStep(challenge, enrollmentTotp, enrollmentStep);
    expect(ok.status).toBe(200);
    expect(ok.body.scope).toBe('platform');
    expect(ok.body.recoveryCodes).toHaveLength(10);
    expect(new Set(ok.body.recoveryCodes).size).toBe(10);
    for (const c of ok.body.recoveryCodes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    expect(ok.cookie).toBeTruthy();

    // The stored factor is encrypted, and the stored recovery codes are keyed hashes, never the codes themselves.
    const factor = await sql<{ secret_sealed: string; verified_at: Date | null }>('SELECT secret_sealed, verified_at FROM platform_mfa_factors WHERE user_id = $1', [ownerId]);
    expect(factor[0]!.verified_at).not.toBeNull();
    expect(factor[0]!.secret_sealed.startsWith('v1.')).toBe(true);
    expect(factor[0]!.secret_sealed).not.toContain(base32Encode(ownerSecret));
    const hashes = await sql<{ code_hash: string }>('SELECT code_hash FROM platform_recovery_codes WHERE user_id = $1', [ownerId]);
    expect(hashes).toHaveLength(10);
    expect(new Set(hashes.map(row => row.code_hash)).size).toBe(10);
    for (const row of hashes) expect(row.code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashes.map((h) => h.code_hash)).not.toContain(ok.body.recoveryCodes[0]);

    const unified = await call('POST', '/api/auth/login', { body: { email: OWNER, password: PASSWORD, role: 'admin' } });
    expect(unified.body.mfa.purpose).toBe('verify');
    expect(unified.cookie).toBeUndefined();
    expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'platform.mfa_enrolled'")).toEqual([{ n: 1 }]);
    // The operator code was spent by this enrollment, in the same transaction as the verified factor.
    expect(await sql('SELECT count(*)::int AS n FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL', [ownerId])).toEqual([{ n: 0 }]);
    expect(await sql('SELECT count(*)::int AS n FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NOT NULL', [ownerId])).toEqual([{ n: 1 }]);
    const me = await call('GET', '/api/super-admin/overview', { cookie: ok.cookie });
    expect(me.status).toBe(200);
  });

  it('refuses a replayed code for the same step, and does not let enrollment overwrite a verified authenticator', async () => {
    const before = await sql<{ secret_sealed: string }>('SELECT secret_sealed FROM platform_mfa_factors WHERE user_id = $1', [ownerId]);
    const r = await passwordStep(OWNER);
    expect(r.body.mfa.purpose).toBe('verify');
    expect(r.body.mfa.enrollment).toBeUndefined();
    const after = await sql<{ secret_sealed: string }>('SELECT secret_sealed FROM platform_mfa_factors WHERE user_id = $1', [ownerId]);
    expect(after[0]!.secret_sealed).toBe(before[0]!.secret_sealed);

    // After the clock advances the enrolled code is still in the drift window, but cannot be reused.
    const replay = await secondFactorAtStep(r.body.mfa.challenge, enrollmentTotp, enrollmentStep + 1);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('CODE_REUSED');
  });

  it('accepts the next step, rejects a reused challenge, and expires challenges', async () => {
    const r = await passwordStep(OWNER);
    const nextStep = enrollmentStep + 1;
    const nextCode = totpAt(ownerSecret, nextStep);
    const ok = await secondFactorAtStep(r.body.mfa.challenge, nextCode, nextStep);
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toBeUndefined();
    expect(ok.body.scope).toBe('platform');

    const reused = await secondFactorAtStep(r.body.mfa.challenge, nextCode, nextStep);
    expect(reused.status).toBe(401);
    expect(reused.body.error.code).toBe('CHALLENGE_INVALID');

    const stale = await passwordStep(OWNER);
    await sql("UPDATE platform_mfa_challenges SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [sha256(stale.body.mfa.challenge)]);
    const expired = await secondFactor(stale.body.mfa.challenge, codeFor(ownerSecret, 2));
    expect(expired.body.error.code).toBe('CHALLENGE_INVALID');
  });

  it('locks a challenge after repeated wrong codes', async () => {
    const r = await passwordStep(OWNER);
    const attempts: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await secondFactor(r.body.mfa.challenge, codeFor(ownerSecret, 10 + i));
      attempts.push(res.body.error.code);
    }
    expect(attempts).toEqual(['INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE']);
    const locked = await secondFactor(r.body.mfa.challenge, codeFor(ownerSecret));
    expect(locked.status).toBe(401);
    expect(locked.body.error.code).toBe('CHALLENGE_EXHAUSTED');
  });

  it('refuses a manipulated sign-in body that declares a role, scope or flag', async () => {
    const r = await call('POST', '/api/super-admin/login', {
      body: { email: OWNER, password: PASSWORD, role: 'super_admin', scope: 'platform', isSuperAdmin: true }
    });
    expect(r.status).toBe(400);
  });

  it('refuses a client-declared super_admin role on the ordinary sign-in', async () => {
    const r = await call('POST', '/api/auth/login', { body: { email: OWNER, password: PASSWORD, role: 'super_admin' } });
    expect(r.status).toBe(400);
  });

  it('gives a platform session the overview, and no access to tenant or socket paths', async () => {
    const s = await platformSession(OWNER);
    const me = await call('GET', '/api/auth/me', { cookie: s.cookie });
    expect(me.body.scope).toBe('platform');
    expect(me.body.platformAccess).toBe(true);
    const overview = await call('GET', '/api/super-admin/overview', { cookie: s.cookie });
    expect(overview.status).toBe(200);
    expect(overview.body.counts.college_admins).toBeGreaterThanOrEqual(1);
    const ownerHash = (await sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [ownerId]))[0]!.password_hash;
    expect(JSON.stringify(overview.body)).not.toContain(ownerHash);
    expect(JSON.stringify(overview.body)).not.toMatch(/\$scrypt|[a-f0-9]{64}|csrf/i);
    expect((await call('GET', '/api/admin/stats', { cookie: s.cookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
    expect((await call('GET', '/api/routes', { cookie: s.cookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
    const ticket = await call('POST', '/api/auth/socket-ticket', { cookie: s.cookie, csrf: s.csrf });
    expect(ticket.body.error.code).toBe('FORBIDDEN_SCOPE');
  });

  it('refuses platform routes to students, drivers and unauthenticated callers', async () => {
    const student = await login(STUDENT, 'student');
    expect((await call('GET', '/api/super-admin/overview', { cookie: student.cookie })).status).toBe(403);
    expect((await call('GET', '/api/super-admin/overview')).status).toBe(401);
    const driver = await login('d1@t.test', 'driver');
    expect((await call('GET', '/api/super-admin/overview', { cookie: driver.cookie })).status).toBe(403);
  });

  /**
   * Test shortcut: clears the replay guard so the current step can be used again. Replay is covered by the
   * enrollment tests above. Without this, codes accepted earlier in the suite would block later step-ups.
   */
  async function freshStep(userId: number) {
    await sql('UPDATE platform_mfa_factors SET last_used_step = NULL WHERE user_id = $1', [userId]);
  }

  it('requires password and a current authenticator code for step-up', async () => {
    const s = await platformSession(OWNER);
    await sql('UPDATE sessions SET reauthenticated_at = NULL WHERE token_hash = $1', [sha256(tokenOf(s.cookie))]);
    const stale = await call('POST', '/api/super-admin/sessions/revoke-all', { cookie: s.cookie, csrf: s.csrf });
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe('REAUTH_REQUIRED');

    await freshStep(ownerId);
    const wrongCode = await call('POST', '/api/super-admin/reauth', { body: { password: PASSWORD, code: codeFor(ownerSecret, 20) }, cookie: s.cookie, csrf: s.csrf });
    expect(wrongCode.status).toBe(401);
    await freshStep(ownerId);
    const wrongPassword = await call('POST', '/api/super-admin/reauth', { body: { password: 'wrong-password-123', code: codeFor(ownerSecret) }, cookie: s.cookie, csrf: s.csrf });
    expect(wrongPassword.status).toBe(401);
    await freshStep(ownerId);
    const right = await call('POST', '/api/super-admin/reauth', { body: { password: PASSWORD, code: codeFor(ownerSecret) }, cookie: s.cookie, csrf: s.csrf });
    expect(right.status).toBe(204);
    expect((await call('GET', '/api/super-admin/overview', { cookie: s.cookie })).status).toBe(200);
  });

  it('issues fresh recovery codes only after recent step-up, replacing the old set', async () => {
    const s = await platformSession(OWNER);
    await sql('UPDATE sessions SET reauthenticated_at = NULL WHERE token_hash = $1', [sha256(tokenOf(s.cookie))]);
    expect((await call('POST', '/api/super-admin/mfa/recovery-codes', { cookie: s.cookie, csrf: s.csrf })).body.error.code).toBe('REAUTH_REQUIRED');

    await freshStep(ownerId);
    const reauth = await call('POST', '/api/super-admin/reauth', { body: { password: PASSWORD, code: codeFor(ownerSecret) }, cookie: s.cookie, csrf: s.csrf });
    expect(reauth.status).toBe(204);
    const regen = await call('POST', '/api/super-admin/mfa/recovery-codes', { cookie: s.cookie, csrf: s.csrf });
    expect(regen.status).toBe(200);
    expect(regen.body.recoveryCodes).toHaveLength(10);
    expect(await sql('SELECT count(*)::int AS n FROM platform_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [ownerId])).toEqual([{ n: 10 }]);
    (globalThis as { __codes?: string[] }).__codes = regen.body.recoveryCodes;
  });

  it('signs in with one recovery code as the second factor, keeps the authenticator, revokes other sessions, and refuses the code again', async () => {
    const codes = (globalThis as { __codes?: string[] }).__codes!;
    const other = await platformSession(OWNER);
    const r = await passwordStep(OWNER);
    expect(r.body.mfa.purpose).toBe('verify');
    const ok = await call('POST', '/api/super-admin/login/recovery', { body: { challenge: r.body.mfa.challenge, code: codes[0] } });
    expect(ok.status).toBe(200);
    expect(ok.body.scope).toBe('platform');
    expect(ok.body.authenticatorReset).toBeUndefined();
    expect((await call('GET', '/api/super-admin/overview', { cookie: other.cookie })).status).toBe(401);

    // A recovery code is a second factor, not a reset. The authenticator stays verified, and the other nine codes remain.
    expect(await sql('SELECT verified_at IS NOT NULL AS verified FROM platform_mfa_factors WHERE user_id = $1', [ownerId])).toEqual([{ verified: true }]);
    expect(await sql('SELECT count(*)::int AS n FROM platform_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [ownerId])).toEqual([{ n: 9 }]);

    // The used code cannot sign in again. The account is still a verify challenge, never an enrollment.
    const again = await passwordStep(OWNER);
    expect(again.body.mfa.purpose).toBe('verify');
    const reuse = await call('POST', '/api/super-admin/login/recovery', { body: { challenge: again.body.mfa.challenge, code: codes[0] } });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('INVALID_RECOVERY_CODE');
    expect(reuse.cookie).toBeUndefined();
    expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'platform.recovery_code_used'")).toEqual([{ n: 1 }]);
    expect(await sql("SELECT meta->>'factorReset' AS reset FROM audit_events WHERE action = 'platform.recovery_code_used'")).toEqual([{ reset: 'false' }]);

    // The authenticator still works after a recovery sign-in. The replay guard is cleared so this checks the factor itself.
    await freshStep(ownerId);
    const totp = await secondFactor(again.body.mfa.challenge, codeFor(ownerSecret));
    expect(totp.status).toBe(200);
    expect(totp.body.scope).toBe('platform');
  });

  it('refuses a wrong recovery code, counts the attempt against the challenge, and leaves the codes unchanged', async () => {
    const r = await passwordStep(OWNER);
    const bad = await call('POST', '/api/super-admin/login/recovery', { body: { challenge: r.body.mfa.challenge, code: 'AAAAA-BBBBB' } });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_RECOVERY_CODE');
    expect(bad.body.error.details.attemptsLeft).toBe(4);
    expect(bad.cookie).toBeUndefined();
    expect(await sql('SELECT count(*)::int AS n FROM platform_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [ownerId])).toEqual([{ n: 9 }]);
  });

  it('a password change does not create a platform session, and the next sign-in still requires the second factor', async () => {
    const college = await collegeSessionAfterSwitch();
    const change = await call('POST', '/api/auth/change-password', {
      body: { currentPassword: PASSWORD, newPassword: 'rotated-owner-password-1' },
      cookie: college.cookie,
      csrf: college.csrf
    });
    expect(change.status).toBe(200);
    expect(change.body.scope).toBeUndefined();
    const sessions = await sql<{ scope: string }>('SELECT scope FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [ownerId]);
    expect(sessions.every((s) => s.scope === 'college')).toBe(true);
    const sign = await passwordStep(OWNER, 'rotated-owner-password-1');
    expect(sign.status).toBe(200);
    expect(sign.body.mfa.purpose).toBe('verify');
    expect(sign.cookie).toBeUndefined();
    // Restore the known password for the remaining tests.
    await sql('UPDATE users SET password_hash = $2 WHERE id = $1', [ownerId, ownerHashBefore]);
    expect((await passwordStep(OWNER)).status).toBe(200);
  });

  it('lets exactly one of two concurrent requests consume the same challenge and code', async () => {
    await freshStep(ownerId);
    const r = await passwordStep(OWNER);
    const code = codeFor(ownerSecret);
    const platformSessions = async () =>
      (await sql<{ n: number }>("SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND scope = 'platform' AND revoked_at IS NULL", [ownerId]))[0]!.n;
    const before = await platformSessions();
    const [a, b] = await Promise.all([
      secondFactor(r.body.mfa.challenge, code),
      secondFactor(r.body.mfa.challenge, code)
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    const loser = a.status === 200 ? b : a;
    expect(['CHALLENGE_INVALID', 'CODE_REUSED']).toContain(loser.body.error.code);
    // Only the winner issued a session.
    expect((await platformSessions()) - before).toBe(1);
  });

  it('blocks a platform session whose grant is revoked directly in the database, on the next request', async () => {
    await cli(['grant', '--email', OTHER]);
    const s = await platformSession(OTHER);
    expect((await call('GET', '/api/super-admin/overview', { cookie: s.cookie })).status).toBe(200);
    await sql('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1', [otherId]);
    const denied = await call('GET', '/api/super-admin/overview', { cookie: s.cookie });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('PLATFORM_ACCESS_REVOKED');
    await sql('UPDATE platform_admins SET revoked_at = NULL WHERE user_id = $1', [otherId]);
    await sql('DELETE FROM sessions WHERE user_id = $1', [otherId]);
  });

  it('invalidates an unfinished enrollment when the operator replaces its authorization', async () => {
    await withProbeAdmin(async (email) => {
      const first = await passwordStep(email, PASSWORD, await enrollmentCode(email));
      expect(first.status).toBe(200);
      const { challenge, enrollment } = first.body.mfa;
      await enrollmentCode(email);
      const rejected = await secondFactor(challenge, codeFor(secretFromEnrollment(enrollment.manualKey)));
      expect(rejected.status).toBe(401);
      expect(rejected.body.error.code).toBe('CHALLENGE_INVALID');
      expect(rejected.cookie).toBeUndefined();
    });
  });

  it('protects the last usable grant when another grant belongs to a disabled account', async () => {
    await sql("UPDATE users SET status = 'disabled' WHERE id = $1", [otherId]);
    try {
      await expect(cli(['revoke', '--email', OWNER, '--confirm', OWNER])).rejects.toThrow(/last active platform administrator/);
    } finally {
      await sql("UPDATE users SET status = 'active' WHERE id = $1", [otherId]);
    }
  });

  it('keeps platform access when the home college cannot accept a scope switch', async () => {
    const session = await platformSession(OWNER);
    const [account] = await sql<{ college_id: number }>('SELECT college_id FROM users WHERE id = $1', [ownerId]);
    await sql("UPDATE colleges SET status = 'suspended' WHERE id = $1", [account!.college_id]);
    try {
      const refused = await call('POST', '/api/super-admin/switch-to-college', writeAs(session));
      expect(refused.status).toBe(403);
      expect((await call('GET', '/api/super-admin/overview', { cookie: session.cookie })).status).toBe(200);
    } finally {
      await sql("UPDATE colleges SET status = 'active' WHERE id = $1", [account!.college_id]);
    }
  });

  it('rotates one platform session into at most one college session', async () => {
    const session = await platformSession(OWNER);
    const results = await Promise.all([1, 2].map(() => call('POST', '/api/super-admin/switch-to-college', writeAs(session))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(results.filter((r) => r.cookie)).toHaveLength(1);
  });

  it('refuses to remove the last active platform administrator, then revokes and signs out sessions', async () => {
    expect(await sql('SELECT count(*)::int AS n FROM platform_admins WHERE revoked_at IS NULL')).toEqual([{ n: 2 }]);
    await cli(['revoke', '--email', OTHER, '--confirm', OTHER]);
    await expect(cli(['revoke', '--email', OWNER, '--confirm', OWNER])).rejects.toThrow(/last active platform administrator/);
    await cli(['grant', '--email', OTHER]);
    const held = await platformSession(OWNER);
    expect(await cli(['revoke', '--email', OWNER, '--confirm', OWNER])).toMatch(/revoked/);
    expect((await call('GET', '/api/super-admin/overview', { cookie: held.cookie })).status).toBe(401);
    expect((await call('GET', '/api/admin/stats', { cookie: (await login(OWNER, 'admin')).cookie })).status).toBe(200);
    expect((await passwordStep(OWNER)).status).toBe(401);
    const audit = await sql<{ college_id: number | null }>(
      "SELECT college_id FROM audit_events WHERE action = 'platform_admin.revoked' AND entity_id = $1",
      [String(ownerId)]
    );
    expect(audit).toEqual([{ college_id: null }]);
    await cli(['grant', '--email', OWNER]);
  });

  it('blocks platform sign-in and platform sessions when the account is disabled, and restores them when re-enabled', async () => {
    const s = await platformSession(OTHER);
    await sql("UPDATE users SET status = 'disabled' WHERE id = $1", [otherId]);
    expect((await call('GET', '/api/super-admin/overview', { cookie: s.cookie })).status).toBe(401);
    expect((await passwordStep(OTHER)).body.error.code).toBe('ACCOUNT_DISABLED');
    await sql("UPDATE users SET status = 'active' WHERE id = $1", [otherId]);
    // Re-enabled, the account signs in again once it presents a live operator enrollment code.
    expect((await passwordStep(OTHER, PASSWORD, await enrollmentCode(OTHER))).status).toBe(200);
  });

  it('binds an enrollment code to one account: another administrator with no authenticator cannot use it', async () => {
    const THIRD = 'third@t.test';
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) SELECT $1, 'Third admin', 'admin', password_hash, college_id FROM users WHERE id = $2",
      [THIRD, otherId]
    );
    await cli(['grant', '--email', THIRD]);
    const code = await enrollmentCode(OTHER);
    const crossed = await passwordStep(THIRD, PASSWORD, code);
    expect(crossed.status).toBe(403);
    expect(crossed.body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
    expect(crossed.body.mfa).toBeUndefined();
    // The code still belongs to its own account and is still open.
    expect(await sql('SELECT count(*)::int AS n FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL', [otherId])).toEqual([{ n: 1 }]);
    expect(await sql('SELECT count(*)::int AS n FROM platform_mfa_factors WHERE user_id = (SELECT id FROM users WHERE email = $1)', [THIRD])).toEqual([{ n: 0 }]);
    await cli(['revoke', '--email', THIRD, '--confirm', THIRD]);
  });

  it('operator reset removes the authenticator and signs out every session, and a password alone cannot enroll again', async () => {
    const s = await platformSession(OTHER);
    await expect(platformAdmin(['mfa-reset', '--email', OTHER, '--confirm', OTHER], cliEnv(), { readPassword: async () => 'wrong-password-123' })).rejects.toThrow(/does not match/);
    await expect(platformAdmin(['mfa-reset', '--email', OTHER], cliEnv(), { readPassword: async () => PASSWORD })).rejects.toThrow(/--confirm/);
    expect(await platformAdmin(['mfa-reset', '--email', OTHER, '--confirm', OTHER], cliEnv(), { readPassword: async () => PASSWORD })).toMatch(/Authenticator reset/);
    expect((await call('GET', '/api/super-admin/overview', { cookie: s.cookie })).status).toBe(401);
    const alone = await passwordStep(OTHER);
    expect(alone.status).toBe(403);
    expect(alone.body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
    expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'platform_admin.mfa_reset'")).toEqual([{ n: 1 }]);
  });

  it('an operator code that expires before the first authenticator code is checked spends nothing and signs nobody in', async () => {
    const r = await passwordStep(OTHER, PASSWORD, await enrollmentCode(OTHER));
    expect(r.body.mfa.purpose).toBe('enroll');
    // Age the code past its expiry (created_at moves back too, to keep expires_at after created_at).
    await sql("UPDATE platform_enrollment_authorizations SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute' WHERE user_id = $1 AND consumed_at IS NULL", [otherId]);
    const late = await secondFactor(r.body.mfa.challenge, codeFor(secretFromEnrollment(r.body.mfa.enrollment.manualKey)));
    expect(late.status).toBe(403);
    expect(late.body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
    expect(late.cookie).toBeUndefined();
    expect(await sql('SELECT verified_at FROM platform_mfa_factors WHERE user_id = $1', [otherId])).toEqual([{ verified_at: null }]);
    expect(await sql('SELECT count(*)::int AS n FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NOT NULL', [otherId])).toEqual([{ n: 0 }]);
    expect(await sql("SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND scope = 'platform' AND revoked_at IS NULL", [otherId])).toEqual([{ n: 0 }]);
  });

  it('answers sensitive platform responses with no-store, so they are never cached', async () => {
    const r = await call('POST', '/api/super-admin/login', { body: { email: OTHER, password: 'wrong-password-123' } });
    expect(r.headers?.['cache-control']).toMatch(/no-store/);
    const ov = await call('GET', '/api/super-admin/overview');
    expect(ov.headers?.['cache-control']).toMatch(/no-store/);
  });

  it('signs out every session of the account on request, after recent step-up', async () => {
    const s = await platformSession(OWNER);
    const extra = await collegeSessionAfterSwitch();
    expect((await call('GET', '/api/auth/me', { cookie: extra.cookie })).status).toBe(200);
    await sql('UPDATE sessions SET reauthenticated_at = NULL WHERE token_hash = $1', [sha256(tokenOf(s.cookie))]);
    const stale = await call('POST', '/api/super-admin/sessions/revoke-all', { cookie: s.cookie, csrf: s.csrf });
    expect(stale.body.error.code).toBe('REAUTH_REQUIRED');
    expect((await call('GET', '/api/auth/me', { cookie: extra.cookie })).status).toBe(200);

    await freshStep(ownerId);
    expect((await call('POST', '/api/super-admin/reauth', { body: { password: PASSWORD, code: codeFor(ownerSecret) }, cookie: s.cookie, csrf: s.csrf })).status).toBe(204);
    await freshStep(ownerId);
    const revoke = await call('POST', '/api/super-admin/sessions/revoke-all', { cookie: s.cookie, csrf: s.csrf });
    expect(revoke.status).toBe(200);
    expect(revoke.body.revokedSessions).toBeGreaterThanOrEqual(2);
    expect((await call('GET', '/api/auth/me', { cookie: extra.cookie })).status).toBe(401);
    expect((await call('GET', '/api/super-admin/overview', { cookie: s.cookie })).status).toBe(401);
  });

  it('stops a college administrator from disabling a platform owner through the college dashboard', async () => {
    const college = (await sql<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'"))[0]!.id;
    await sql(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('guard-admin@t.test', 'Guard admin', 'admin', $1, $2)",
      [await hashPassword(PASSWORD), college]
    );
    const guard = await login('guard-admin@t.test', 'admin');
    const r = await call('PATCH', `/api/admin/users/${ownerId}`, { ...writeAs(guard), body: { status: 'disabled' } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PLATFORM_ADMIN_PROTECTED');
    expect(await sql('SELECT status FROM users WHERE id = $1', [ownerId])).toEqual([{ status: 'active' }]);
    expect((await call('GET', '/api/auth/me', { cookie: (await collegeSessionAfterSwitch()).cookie })).status).toBe(200);
  });

  it('keeps historical records, foreign keys and college membership intact', async () => {
    const college = (await sql<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'"))[0]!.id;
    const owner = await sql<{ college_id: number; role: string }>('SELECT college_id, role FROM users WHERE id = $1', [ownerId]);
    expect(owner).toEqual([{ college_id: college, role: 'admin' }]);
    expect(await sql('SELECT count(*)::int AS n FROM announcements WHERE created_by = $1 AND college_id = $2', [ownerId, college])).toEqual([{ n: 1 }]);
    expect(await sql('SELECT DISTINCT role FROM users ORDER BY role')).toEqual([{ role: 'admin' }, { role: 'driver' }, { role: 'student' }]);
    expect(await sql('SELECT count(*)::int AS n FROM users WHERE college_id IS NULL')).toEqual([{ n: 0 }]);
  });

  describe('platform session timeouts', () => {
    /** Moves a session's deadlines into the past, so the server must enforce them on the next request. */
    const ageSession = (hash: string, sql_: string) => sql(sql_, [hash]);
    const tokenHashOf = (cookie: string) => sha256(tokenOf(cookie));
    const lastActive = async (hash: string) =>
      (await sql<{ last_active_at: Date }>('SELECT last_active_at FROM sessions WHERE token_hash = $1', [hash]))[0]!.last_active_at;

    it('a platform session carries an idle deadline and an absolute deadline eight hours after sign-in', async () => {
      const { cookie } = await platformSession(OWNER);
      const [row] = await sql<{ absolute_expires_at: Date; expires_at: Date; last_active_at: Date }>(
        'SELECT absolute_expires_at, expires_at, last_active_at FROM sessions WHERE token_hash = $1', [tokenHashOf(cookie)]
      );
      const absolute = new Date(row!.absolute_expires_at).getTime() - Date.now();
      expect(absolute).toBeGreaterThan(PLATFORM_ABSOLUTE_MS - 60_000);
      expect(absolute).toBeLessThanOrEqual(PLATFORM_ABSOLUTE_MS);
      expect(new Date(row!.expires_at).getTime()).toBe(new Date(row!.absolute_expires_at).getTime());
      expect(Date.now() - new Date(row!.last_active_at).getTime()).toBeLessThan(60_000);
    });

    it('refuses a platform session that has been idle for more than 15 minutes, even though its cookie is still valid', async () => {
      const { cookie, csrf } = await platformSession(OWNER);
      await ageSession(tokenHashOf(cookie), `UPDATE sessions SET last_active_at = now() - interval '${PLATFORM_IDLE_MS / 60_000 + 1} minutes' WHERE token_hash = $1`);
      expect((await call('GET', '/api/super-admin/overview', { cookie })).status).toBe(401);
      expect((await call('POST', '/api/super-admin/activity', { cookie, csrf })).status).toBe(401);
    });

    it('background polling of the session check does not refresh the idle clock', async () => {
      const { cookie } = await platformSession(OWNER);
      const hash = tokenHashOf(cookie);
      await ageSession(hash, "UPDATE sessions SET last_active_at = now() - interval '10 minutes' WHERE token_hash = $1");
      const before = await lastActive(hash);
      for (let i = 0; i < 3; i += 1) {
        expect((await call('GET', '/api/auth/me', { cookie })).status).toBe(200);
        expect((await call('GET', '/api/super-admin/overview', { cookie })).status).toBe(200);
      }
      expect((await lastActive(hash)).getTime()).toBe(before.getTime());
    });

    it('a user-driven activity report refreshes the idle clock and returns the server deadlines', async () => {
      const { cookie, csrf } = await platformSession(OWNER);
      const hash = tokenHashOf(cookie);
      await ageSession(hash, "UPDATE sessions SET last_active_at = now() - interval '10 minutes' WHERE token_hash = $1");
      const [before] = await sql<{ absolute_expires_at: Date }>(
        'SELECT absolute_expires_at FROM sessions WHERE token_hash = $1', [hash]
      );
      const res = await call('POST', '/api/super-admin/activity', { cookie, csrf });
      expect(res.status).toBe(200);
      const body = res.body as { idleExpiresAt: string; absoluteExpiresAt: string; idleTimeoutMs: number };
      expect(body.idleTimeoutMs).toBe(PLATFORM_IDLE_MS);
      expect(new Date(body.idleExpiresAt).getTime() - Date.now()).toBeGreaterThan(PLATFORM_IDLE_MS - 60_000);
      const activeAt = await lastActive(hash);
      expect(Date.now() - activeAt.getTime()).toBeLessThan(60_000);
      expect(new Date(body.idleExpiresAt).getTime()).toBe(activeAt.getTime() + PLATFORM_IDLE_MS);
      const [after] = await sql<{ absolute_expires_at: Date }>(
        'SELECT absolute_expires_at FROM sessions WHERE token_hash = $1', [hash]
      );
      expect(body.absoluteExpiresAt).toBe(before!.absolute_expires_at.toISOString());
      expect(after!.absolute_expires_at).toEqual(before!.absolute_expires_at);
    });

    it('the absolute lifetime cannot be extended by activity', async () => {
      const { cookie, csrf } = await platformSession(OWNER);
      const hash = tokenHashOf(cookie);
      await ageSession(hash, "UPDATE sessions SET absolute_expires_at = now() - interval '1 second', expires_at = now() - interval '1 second' WHERE token_hash = $1");
      expect((await call('POST', '/api/super-admin/activity', { cookie, csrf })).status).toBe(401);
      expect((await call('GET', '/api/super-admin/overview', { cookie })).status).toBe(401);
    });

    it('a user-driven write still refreshes the idle clock', async () => {
      const { cookie, csrf } = await platformSession(OWNER);
      const hash = tokenHashOf(cookie);
      await ageSession(hash, "UPDATE sessions SET last_active_at = now() - interval '10 minutes' WHERE token_hash = $1");
      // A refused write still counts as user activity: the operator acted, the server rejected the action.
      await call('POST', '/api/super-admin/colleges', { cookie, csrf, body: { name: '', slug: '' } });
      expect(Date.now() - (await lastActive(hash)).getTime()).toBeLessThan(60_000);
    });

    it('college sessions are not subject to the platform idle timeout', async () => {
      const id = await userIdOf(OTHER);
      const s = await createSession(db, id, config.sessionTtlMs, 'college');
      await sql("UPDATE sessions SET last_active_at = now() - interval '2 hours' WHERE token_hash = $1", [sha256(s.token)]);
      expect((await call('GET', '/api/auth/me', { cookie: `${SESSION_COOKIE}=${s.token}` })).status).toBe(200);
    });
  });
});

describe('college lifecycle (Priority 2)', () => {
  const PLATFORM = 'lc-platform@t.test';
  const SLUG = 'lifecycle-college';
  const XA = 'xa@lc.test';
  const COLLEGE_ADMIN = 'ordinary-admin@lc.test';
  const XS = 'xs@lc.test';
  const XD = 'xd@lc.test';
  const cliEnvLc = () => ({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });

  let collegeId = 0;
  let xaId = 0;
  let xdId = 0;
  let xaSession: Session;
  let xsSession: Session;
  let xdSession: Session;
  let platformSessionCookie = '';
  let platformSessionCsrf = '';
  let xaPlatformCookie = '';
  let tripsBefore = 0;
  let incidentId = 0;

  /** A platform session with a fresh step-up, for sensitive lifecycle actions. The password and TOTP flow is tested above. */
  async function freshPlatform(userId: number): Promise<{ cookie: string; csrf: string }> {
    const s = await createPlatformSession(db, userId, new Date());
    return { cookie: `${SESSION_COOKIE}=${s.token}`, csrf: s.csrfToken };
  }

  async function switchXaToCollege(): Promise<Session> {
    const response = await call('POST', '/api/super-admin/switch-to-college', writeAs(await freshPlatform(xaId)));
    expect(response.status).toBe(200);
    return { cookie: response.cookie!, csrf: response.body.csrfToken, user: response.body.user };
  }

  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD);
    const platformId = (await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash, college_id) SELECT $1, 'Lifecycle platform admin', 'admin', $2, id FROM colleges WHERE slug = 'existing-campus' RETURNING id",
      [PLATFORM, hash]
    ))[0]!.id;
    await platformAdmin(['grant', '--email', PLATFORM], cliEnvLc(), { readPassword: async () => PASSWORD });
    const op = await freshPlatform(platformId);
    platformSessionCookie = op.cookie;
    platformSessionCsrf = op.csrf;
    // The created college is the one under test. Creating it goes through the real endpoint.
    const created = await call('POST', '/api/super-admin/colleges', { body: { slug: SLUG, name: 'Lifecycle college' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(created.status).toBe(201);
    collegeId = created.body.college.id;
    await runtime.provisionCollege(collegeId);
    xaId = (await sql<{ id: number }>(
      'INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [XA, 'LC admin', 'admin', hash, collegeId]
    ))[0]!.id;
    await sql('INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5)', [COLLEGE_ADMIN, 'Ordinary LC admin', 'admin', hash, collegeId]);
    await sql('INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5)', [XS, 'LC student', 'student', hash, collegeId]);
    xdId = (await sql<{ id: number }>(
      'INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [XD, 'LC driver', 'driver', hash, collegeId]
    ))[0]!.id;
    const bus = (await sql<{ id: number }>("INSERT INTO buses (code, capacity, college_id) VALUES ('LC-B1', 30, $1) RETURNING id", [collegeId]))[0]!.id;
    const route = (await sql<{ id: number }>("INSERT INTO routes (code, name, college_id) VALUES ('LC-R1', 'LC route', $1) RETURNING id", [collegeId]))[0]!.id;
    await sql('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [bus, collegeId]);
    await sql('INSERT INTO assignments (driver_id, bus_id, route_id, college_id) VALUES ($1, $2, $3, $4)', [xdId, bus, route, collegeId]);
    // A platform administrator whose own college is about to be suspended.
    await sql("UPDATE users SET college_id = $1 WHERE id = $2", [collegeId, xaId]);
    await platformAdmin(['grant', '--email', XA], cliEnvLc(), { readPassword: async () => PASSWORD });
    xaPlatformCookie = (await freshPlatform(xaId)).cookie;
    xaSession = await switchXaToCollege();
    xsSession = await login(XS, 'student');
    xdSession = await login(XD, 'driver');
  });

  it('creates a college only after a recent step-up, with a valid unique address, and audits it', async () => {
    const stale = await createPlatformSession(db, xaId, null);
    const r = await call('POST', '/api/super-admin/colleges', { body: { slug: 'stale-step', name: 'No step-up' }, cookie: `${SESSION_COOKIE}=${stale.token}`, csrf: stale.csrfToken });
    expect(r.body.error.code).toBe('REAUTH_REQUIRED');
    expect((await call('POST', '/api/super-admin/colleges', { body: { slug: 'Bad Slug', name: 'x' }, cookie: platformSessionCookie, csrf: platformSessionCsrf })).status).toBe(400);
    expect((await call('POST', '/api/super-admin/colleges', { body: { slug: SLUG, name: 'Again' }, cookie: platformSessionCookie, csrf: platformSessionCsrf })).body.error.code).toBe('SLUG_TAKEN');
    expect((await call('POST', '/api/super-admin/colleges', { body: { slug: 'nope', name: 'x' }, cookie: xaSession.cookie, csrf: xaSession.csrf })).body.error.code).toBe('FORBIDDEN_SCOPE');
    const audit = await sql<{ college_id: number | null }>("SELECT college_id FROM audit_events WHERE action = 'college.created' AND entity_id = $1", [String(collegeId)]);
    expect(audit).toEqual([{ college_id: null }]);
  });

  it('lists and details colleges with status filters, search and counts', async () => {
    const active = await call('GET', '/api/super-admin/colleges?status=active&q=lifecycle', { cookie: platformSessionCookie });
    expect(active.status).toBe(200);
    expect(active.body.items.map((c: { slug: string }) => c.slug)).toContain(SLUG);
    expect((await call('GET', '/api/super-admin/colleges?status=deleted', { cookie: platformSessionCookie })).status).toBe(400);
    const detail = await call('GET', `/api/super-admin/colleges/${collegeId}`, { cookie: platformSessionCookie });
    expect(detail.status).toBe(200);
    expect(detail.body.counts).toMatchObject({ members: 4, admins: 2, drivers: 1, students: 1, buses: 1, activeTrips: 0 });
    expect((await call('GET', '/api/super-admin/colleges/99999999', { cookie: platformSessionCookie })).status).toBe(404);
  });

  it('starts a live trip and opens a student socket before the college is suspended', async () => {
    const started = await call('POST', '/api/driver/trips', { ...writeAs(xdSession), body: {} });
    expect(started.status).toBe(201);
    const socket = await connectSocket(await ticketFor(xsSession));
    (globalThis as { __lcSocket?: Socket }).__lcSocket = socket;
    tripsBefore = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM trips WHERE college_id = $1', [collegeId]))[0]!.n;
    expect(tripsBefore).toBe(1);
  });

  it('refuses suspension without a reason, and refuses while trips run unless the operator confirms ending them', async () => {
    const noReason = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'suspend' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.code).toBe('REASON_REQUIRED');
    const needsConfirm = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'suspend', reason: 'Fee dispute' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(needsConfirm.status).toBe(409);
    expect(needsConfirm.body.error.code).toBe('ACTIVE_TRIPS');
    expect(needsConfirm.body.error.details.activeTrips).toBe(1);
    expect((await sql<{ status: string }>('SELECT status FROM colleges WHERE id = $1', [collegeId]))[0]!.status).toBe('active');
    expect(await sql("SELECT count(*)::int AS n FROM trips WHERE college_id = $1 AND status = 'active'", [collegeId])).toEqual([{ n: 1 }]);
  });

  it('suspends: ends running trips, releases assignments, revokes college sessions, keeps platform sessions, and audits', async () => {
    const socketClosed = new Promise<string>((resolve) => (globalThis as { __lcSocket?: Socket }).__lcSocket!.once('disconnect', resolve));
    // An unresolved emergency incident must be acknowledged before the college is suspended.
    const busForIncident = (await sql<{ id: number }>("SELECT id FROM buses WHERE code = 'LC-B1' AND college_id = $1", [collegeId]))[0]!.id;
    const tripForIncident = (await sql<{ id: number }>('SELECT id FROM trips WHERE college_id = $1 AND status = $2', [collegeId, 'active']))[0]!.id;
    incidentId = (await sql<{ id: number }>(
      "INSERT INTO incidents (type, bus_id, trip_id, reported_by, note, college_id) VALUES ('BREAKDOWN', $1, $2, $3, 'Tyre burst', $4) RETURNING id",
      [busForIncident, tripForIncident, xdId, collegeId]
    ))[0]!.id;
    const warned = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, {
      body: { action: 'suspend', reason: 'Fee dispute', endActiveTrips: true },
      cookie: platformSessionCookie,
      csrf: platformSessionCsrf
    });
    expect(warned.status).toBe(409);
    expect(warned.body.error.code).toBe('OPEN_INCIDENTS');
    expect(warned.body.error.details.openIncidents).toBe(1);
    expect(await sql('SELECT status FROM trips WHERE college_id = $1 AND id = $2', [collegeId, tripForIncident])).toEqual([{ status: 'active' }]);

    const r = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, {
      body: { action: 'suspend', reason: 'Fee dispute', endActiveTrips: true, acknowledgeOpenIncidents: true },
      cookie: platformSessionCookie,
      csrf: platformSessionCsrf
    });
    expect(r.status).toBe(200);
    expect(r.body.effects.openIncidents).toBe(1);
    // Ended by the administration, not by the driver: the trip must not read as a completed journey.
    expect(await sql('SELECT end_reason FROM trips WHERE college_id = $1 AND id = $2', [collegeId, tripForIncident])).toEqual([{ end_reason: 'administrative' }]);
    expect(r.body.college.status).toBe('suspended');
    expect(r.body.college.statusReason).toBe('Fee dispute');
    expect(r.body.effects.endedTrips).toBe(1);
    expect(r.body.effects.releasedAssignments).toBe(1);
    expect(r.body.effects.revokedSessions).toBeGreaterThanOrEqual(3);

    expect(await sql('SELECT status, ended_at IS NOT NULL AS ended FROM trips WHERE college_id = $1', [collegeId])).toEqual([{ status: 'ended', ended: true }]);
    expect(await sql('SELECT count(*)::int AS n FROM assignments WHERE college_id = $1 AND active', [collegeId])).toEqual([{ n: 0 }]);
    expect(await sql("SELECT count(*)::int AS n FROM driver_notifications WHERE driver_id = $1 AND kind = 'revoked'", [xdId])).toEqual([{ n: 1 }]);
    // Platform-scoped sessions of the same account are not revoked by a college action.
    const xaScope = await sql<{ scope: string; revoked: boolean }>(
      'SELECT scope, revoked_at IS NOT NULL AS revoked FROM sessions WHERE user_id = $1 AND scope = $2 ORDER BY created_at DESC LIMIT 1',
      [xaId, 'platform']
    );
    expect(xaScope).toEqual([{ scope: 'platform', revoked: false }]);
    expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'college.suspended' AND entity_id = $1 AND college_id IS NULL AND meta->>'reason' = 'Fee dispute'", [String(collegeId)])).toEqual([{ n: 1 }]);
    // The live student socket is closed on every instance through LISTEN/NOTIFY.
    expect(await socketClosed).toBeTruthy();
  });

  it('closes existing college sessions at once, refuses new college sign-ins with the reason, and refuses socket tickets', async () => {
    expect((await call('GET', '/api/admin/stats', { cookie: xaSession.cookie })).status).toBe(401);
    expect((await call('GET', '/api/auth/me', { cookie: xsSession.cookie })).status).toBe(401);
    expect((await call('POST', '/api/auth/socket-ticket', writeAs(xsSession))).status).toBe(401);

    const admin = await call('POST', '/api/auth/login', { body: { email: COLLEGE_ADMIN, password: PASSWORD, role: 'admin' } });
    expect(admin.status).toBe(403);
    expect(admin.body.error.code).toBe('COLLEGE_SUSPENDED');
    expect(admin.cookie).toBeUndefined();
    const student = await call('POST', '/api/auth/login', { body: { email: XS, password: PASSWORD, role: 'student' } });
    expect(student.body.error.code).toBe('COLLEGE_SUSPENDED');
    // A wrong password still gets the ordinary answer, so the status is not revealed to someone without the password.
    expect((await call('POST', '/api/auth/login', { body: { email: XS, password: 'wrong-password-123', role: 'student' } })).body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('keeps platform access for an administrator whose college is suspended, and keeps college routes closed to that session', async () => {
    const overview = await call('GET', '/api/super-admin/overview', { cookie: xaPlatformCookie });
    expect(overview.status).toBe(200);
    const me = await call('GET', '/api/auth/me', { cookie: xaPlatformCookie });
    expect(me.body.scope).toBe('platform');
    expect(me.body.platformAccess).toBe(true);
    expect((await call('GET', '/api/admin/stats', { cookie: xaPlatformCookie })).body.error.code).toBe('FORBIDDEN_SCOPE');
  });

  it('refuses trip start in the service layer even when the request bypasses the middleware', async () => {
    await expect(startTrip({ db, config } as never, xdId, 'live')).rejects.toMatchObject({ code: 'COLLEGE_SUSPENDED' });
    expect(await sql("SELECT count(*)::int AS n FROM trips WHERE college_id = $1 AND status = 'active'", [collegeId])).toEqual([{ n: 0 }]);
  });

  it('refuses telemetry from a suspended college in the service layer, and writes no sample', async () => {
    const sample = { seq: 1, lat: 12.9716, lng: 77.5946, accuracyM: 5, recordedAt: new Date().toISOString(), source: 'live' as const };
    const tripId = (await sql<{ id: number }>('SELECT id FROM trips WHERE college_id = $1 ORDER BY id DESC LIMIT 1', [collegeId]))[0]!.id;
    const countSamples = async () => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM telemetry_samples WHERE trip_id = $1', [tripId]))[0]!.n;
    const before = await countSamples();
    await expect(recordTelemetry({ db, config, publish: () => undefined } as never, xdId, tripId, sample)).rejects.toMatchObject({ code: 'COLLEGE_SUSPENDED' });
    expect(await countSamples()).toBe(before);
  });

  it('reactivates the status without restoring trips, assignments or old sessions, and users sign in again', async () => {
    const r = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'reactivate' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(r.status).toBe(200);
    expect(r.body.college.status).toBe('active');
    expect(r.body.college.statusReason).toBeNull();
    expect(r.body.effects).toEqual({ endedTrips: 0, releasedAssignments: 0, revokedSessions: 0, openIncidents: 0 });
    expect((await call('GET', '/api/admin/stats', { cookie: xaSession.cookie })).status).toBe(401);
    expect(await sql("SELECT count(*)::int AS n FROM trips WHERE college_id = $1 AND status = 'active'", [collegeId])).toEqual([{ n: 0 }]);
    expect(await sql('SELECT count(*)::int AS n FROM assignments WHERE college_id = $1 AND active', [collegeId])).toEqual([{ n: 0 }]);
    xaSession = await switchXaToCollege();
    expect((await call('GET', '/api/admin/stats', { cookie: xaSession.cookie })).status).toBe(200);
  });

  it('archives, closes access with the archived reason, refuses direct reactivation, and unarchives to suspended first', async () => {
    const archived = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'archive', reason: 'Campus closed', acknowledgeOpenIncidents: true }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(archived.body.college.status).toBe('archived');
    const blocked = await call('POST', '/api/auth/login', { body: { email: COLLEGE_ADMIN, password: PASSWORD, role: 'admin' } });
    expect(blocked.body.error.code).toBe('COLLEGE_ARCHIVED');
    expect((await call('GET', '/api/admin/stats', { cookie: xaSession.cookie })).status).toBe(401);

    const direct = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'reactivate' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(direct.status).toBe(409);
    expect(direct.body.error.code).toBe('INVALID_TRANSITION');

    const unarchived = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'unarchive' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(unarchived.body.college.status).toBe('suspended');
    const again = await call('POST', `/api/super-admin/colleges/${collegeId}/lifecycle`, { body: { action: 'reactivate' }, cookie: platformSessionCookie, csrf: platformSessionCsrf });
    expect(again.body.college.status).toBe('active');
    xaSession = await switchXaToCollege();
  });

  it('keeps every historical record and foreign key, and records each transition in the college history', async () => {
    expect(await sql('SELECT count(*)::int AS n FROM trips WHERE college_id = $1', [collegeId])).toEqual([{ n: tripsBefore }]);
    // The unresolved incident stays open, under the same college, for platform operators.
    expect(await sql('SELECT status, college_id FROM incidents WHERE id = $1', [incidentId])).toEqual([{ status: 'open', college_id: collegeId }]);
    const trip = await sql<{ bus_id: number; driver_id: number; ended_at: Date | null }>('SELECT bus_id, driver_id, ended_at FROM trips WHERE college_id = $1', [collegeId]);
    expect(trip[0]!.driver_id).toBe(xdId);
    expect(trip[0]!.ended_at).not.toBeNull();
    const detail = await call('GET', `/api/super-admin/colleges/${collegeId}`, { cookie: platformSessionCookie });
    const actions = detail.body.history.map((h: { action: string }) => h.action).reverse();
    expect(actions).toEqual(['college.created', 'college.suspended', 'college.reactivated', 'college.archived', 'college.unarchived', 'college.reactivated']);
  });
});


describe('initial platform owner provisioning', () => {
  const ownerEmail = 'owner.provision.fixture@gmail.com';
  const ownerPassword = 'a-disposable-owner-password';
  const enrollmentCode = randomBytes(32).toString('base64url');
  const input = {
    email: ownerEmail.toUpperCase(),
    confirmEmail: `  ${ownerEmail}  `,
    collegeSlug: 'existing-campus',
    confirmCollegeName: 'Existing campus',
    password: ownerPassword,
    enrollmentCode,
    operation: 'provision' as const
  };

  it('rejects mismatched identity, college confirmation, and an existing Gmail alias', async () => {
    await expect(provisionPlatformOwner(db, { ...input, confirmEmail: 'other@t.test' })).rejects.toThrow(/authorized owner/);
    await expect(provisionPlatformOwner(db, { ...input, confirmCollegeName: 'Other college' })).rejects.toThrow(/did not match/);
    const [alias] = await sql<{ id: number }>(
      `INSERT INTO users (email, full_name, role, password_hash, college_id)
       SELECT 'ownerprovision.fixture+other@gmail.com', 'Existing user', 'admin', $1, id
       FROM colleges WHERE slug = 'existing-campus' RETURNING id`, [await hashPassword(PASSWORD)]
    );
    try {
      await expect(provisionPlatformOwner(db, input)).rejects.toThrow(/existing account/);
      expect(await sql('SELECT user_id FROM platform_admins WHERE user_id = $1', [alias!.id])).toEqual([]);
    } finally {
      await sql("UPDATE users SET email = 'retired-alias-fixture@t.test' WHERE id = $1", [alias!.id]);
    }
  });

  it('rolls back account and grant when enrollment authorization cannot be saved', async () => {
    const [operator] = await sql<{ id: number }>("SELECT id FROM users WHERE email = 'admin@t.test'");
    await sql(`INSERT INTO platform_enrollment_authorizations (token_hash, user_id, expires_at)
               VALUES ($1, $2, now() + interval '10 minutes')`, [sha256(enrollmentCode), operator!.id]);
    try {
      await expect(provisionPlatformOwner(db, input)).rejects.toThrow();
      expect(await sql('SELECT id FROM users WHERE email = $1', [ownerEmail])).toEqual([]);
      expect(await sql("SELECT id FROM audit_events WHERE action = 'platform_owner.provisioned'")).toEqual([]);
    } finally {
      await sql('DELETE FROM platform_enrollment_authorizations WHERE token_hash = $1', [sha256(enrollmentCode)]);
    }
  });

  it('creates exactly one owner, hashes credentials, and leaves the same enrollment authorization on a duplicate run', async () => {
    const outcomes = await Promise.all([provisionPlatformOwner(db, input), provisionPlatformOwner(db, input)]);
    expect(outcomes.sort()).toEqual(['already-provisioned', 'created']);
    const [owner] = await sql<{ id: number; password_hash: string; full_name: string }>(
      'SELECT id, password_hash, full_name FROM users WHERE email = $1', [ownerEmail]
    );
    expect(owner?.full_name).toBeTruthy();
    expect(owner?.password_hash).toMatch(/^scrypt\$/);
    await expect(provisionPlatformOwner(db, { ...input, password: 'different-password-should-not-overwrite' })).resolves.toBe('already-provisioned');
    expect(await sql('SELECT password_hash FROM users WHERE id = $1', [owner!.id])).toEqual([{ password_hash: owner!.password_hash }]);
    expect(await sql('SELECT token_hash FROM platform_enrollment_authorizations WHERE user_id = $1', [owner!.id]))
      .toEqual([{ token_hash: sha256(enrollmentCode) }]);
    expect(await sql('SELECT user_id FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [owner!.id]))
      .toEqual([{ user_id: owner!.id }]);
  });

  it('requires the actual password and one-use enrollment before the unified sign-in issues a platform session', async () => {
    const sign = (password: string, token?: string) => call('POST', '/api/auth/login', {
      body: { email: ` ${ownerEmail.toUpperCase()} `, password, role: 'admin', ...(token && { enrollmentToken: token }) }
    });
    const wrong = await sign('incorrect-owner-password', enrollmentCode);
    expect(wrong.status).toBe(401);
    expect(wrong.body.mfa).toBeUndefined();
    expect(wrong.cookie).toBeUndefined();
    const naked = await sign(ownerPassword);
    expect(naked.body.error.code).toBe('ENROLLMENT_AUTHORIZATION_REQUIRED');
    expect(naked.cookie).toBeUndefined();

    const replacement = randomBytes(32).toString('base64url');
    const renew = { ...input, operation: 'renew-enrollment' as const, enrollmentCode: replacement };
    await expect(provisionPlatformOwner(db, { ...renew, password: 'incorrect-owner-password' })).rejects.toThrow(/could not be verified/);
    await expect(provisionPlatformOwner(db, renew)).rejects.toThrow(/Wait for the existing/);
    await sql("UPDATE platform_enrollment_authorizations SET created_at = now() - interval '16 minutes', expires_at = now() - interval '1 minute' WHERE token_hash = $1", [sha256(enrollmentCode)]);
    await expect(provisionPlatformOwner(db, renew)).resolves.toBe('enrollment-renewed');
    expect((await sign(ownerPassword, enrollmentCode)).status).toBe(403);

    const challenge = await sign(ownerPassword, replacement);
    expect(challenge.status).toBe(200);
    expect(challenge.cookie).toBeUndefined();
    expect(challenge.headers?.['cache-control']).toContain('no-store');
    expect((await call('GET', '/api/super-admin/overview')).status).toBe(401);
    const factor = base32Decode(challenge.body.mfa.enrollment.manualKey);
    const completion = await call('POST', '/api/super-admin/login/mfa', {
      body: { challenge: challenge.body.mfa.challenge, code: totpAt(factor, stepAt(Date.now())) }
    });
    expect(completion.body.scope).toBe('platform');
    expect(completion.body.recoveryCodes).toHaveLength(10);
    expect((await call('GET', '/api/admin/stats', { cookie: completion.cookie })).status).toBe(403);
    expect((await call('GET', '/api/super-admin/overview', { cookie: completion.cookie })).status).toBe(200);
    await expect(provisionPlatformOwner(db, { ...renew, enrollmentCode: randomBytes(32).toString('base64url') }))
      .rejects.toThrow(/already completed/);
    expect((await sign(ownerPassword, replacement)).body.mfa.purpose).toBe('verify');
  });
});

describe('terminal telemetry retries', () => {
  it('returns route completion and the original receipt without updating persisted state', async () => {
    const email = 'receipt-replay@t.test';
    const [driver] = await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, 'Receipt driver', 'driver', $2) RETURNING id",
      [email, await hashPassword(PASSWORD)]
    );
    const [route] = await sql<{ id: number }>("INSERT INTO routes (code, name) VALUES ('REPLAY-ROUTE', 'Receipt replay route') RETURNING id");
    const [bus] = await sql<{ id: number }>("INSERT INTO buses (code, capacity) VALUES ('REPLAY-BUS', 30) RETURNING id");
    await sql("INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, 0, 'Origin', 28.6692, 77.4538), ($1, 1, 'Terminal', 28.6730, 77.4538)", [route!.id]);
    await sql('INSERT INTO bus_live (bus_id, route_id) VALUES ($1, $2)', [bus!.id, route!.id]);
    await sql('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3)', [driver!.id, bus!.id, route!.id]);
    const session = await login(email, 'driver');
    const start = await call('POST', '/api/driver/trips', { ...writeAs(session), body: { source: 'production' } });
    expect(start.status).toBe(201);
    const tripId = start.body.trip.id as number;
    const at = Date.now() - 45_000;
    const sample = (seq: number, lat: number, offsetMs: number) => ({
      seq, lat, lng: 77.4538, accuracyM: 6, recordedAt: new Date(at + offsetMs).toISOString()
    });
    const send = (body: ReturnType<typeof sample>) => call('POST', `/api/driver/trips/${tripId}/telemetry`, { ...writeAs(session), body });
    const persisted = async () => ({
      live: await sql('SELECT version, next_stop_index, received_at FROM bus_live WHERE bus_id = $1', [bus!.id]),
      samples: await sql('SELECT seq, received_at FROM telemetry_samples WHERE trip_id = $1 ORDER BY seq', [tripId])
    });

    try {
      for (const body of [sample(1, 28.6692, 0), sample(2, 28.6692, 6000), sample(3, 28.6730, 26000)]) {
        expect((await send(body)).body.accepted).toBe(true);
      }
      const terminal = sample(4, 28.6730, 32000);
      const first = await send(terminal);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ accepted: true, completed: true, nextStopIndex: 2 });
      expect(Number.isFinite(Date.parse(first.body.acceptedAt))).toBe(true);
      const before = await persisted();
      expect(before.samples).toHaveLength(4);
      expect(before.live).toMatchObject([{ next_stop_index: 2 }]);

      for (const replay of await Promise.all([send(terminal), send(terminal)])) {
        expect(replay.status).toBe(200);
        expect(replay.body).toMatchObject({
          accepted: false, reason: 'DUPLICATE', nextStopIndex: 2, completed: true, acceptedAt: first.body.acceptedAt
        });
      }
      expect(await persisted()).toEqual(before);
    } finally {
      await call('POST', `/api/driver/trips/${tripId}/end`, { ...writeAs(session), body: {} });
    }
  });
});

it.runIf(process.env.BENCH_LIVE === '1' || process.env.BENCH_STATS === '1')('benchmarks visible route reads or admin totals', async () => {
  const dashboard = process.env.BENCH_STATS === '1';
  if (dashboard) {
    await sql("INSERT INTO buses(code, capacity) SELECT 'B-ST-' || i, 30 FROM generate_series(1, 198) i");
    await sql("INSERT INTO users(email, full_name, role, password_hash) SELECT 'bench' || i || '@test.dev', 'Example', 'student', 'unused' FROM generate_series(1, 2000) i");
    await sql('ANALYZE buses; ANALYZE users');
  }
  const path = dashboard ? '/api/admin/stats' : '/api/routes/1/live';
  const { cookie } = await login('admin@t.test', 'admin');
  const times: number[] = [];
  let bytes = 0;
  for (let i = -10; i < 100; i++) {
    const start = performance.now();
    const response = await call('GET', path, { cookie });
    if (i >= 0) times.push(performance.now() - start);
    expect(response.status).toBe(200);
    if (dashboard) expect(response.body).toMatchObject({ buses: 200, activeBuses: 200, fleetSetup: { enabledBuses: 200 } });
    bytes = Buffer.byteLength(JSON.stringify(response.body));
  }
  times.sort((a, b) => a - b);
  process.stdout.write(JSON.stringify({ ms: [times[49], times[94], times[98]], bytes, rss: process.memoryUsage().rss }) + '\n');
});
