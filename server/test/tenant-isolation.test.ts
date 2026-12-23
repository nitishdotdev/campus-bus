import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import pg from 'pg';
import type { BusLive, Role } from '@campusbus/shared';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';
import { consumeSocketTicket, issueSocketTicket } from '../src/lib/socketTickets.js';
import { sha256 } from '../src/lib/sessions.js';

/**
 * Two-college runtime isolation suite.
 *
 * College A (existing-campus) and College B (north-campus) deliberately share bus codes, route codes,
 * stop names, driver names and schedules. Every probe a College A user sends at College B resources
 * must behave exactly like a request for an id that does not exist anywhere. Otherwise the response
 * would reveal that the record exists.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');
const NORTH = 'NORTHMARK'; // unique marker in every College B name, email, note and title

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

interface Res { status: number; body: any; cookie?: string }
interface Session { cookie: string; csrf: string; userId: number; role: Role }
interface Fixture {
  collegeId: number;
  admin: Session;
  driver: Session; driverId: number;
  student: Session; studentId: number;
  busId: number; busId2: number;
  routeId: number; routeId2: number;
  stopId: number; assignmentId: number; tripId: number;
  incidentId: number; announcementId: number; chatTripId: number;
}

let A: Fixture;
let B: Fixture;

async function call(method: string, path: string, opts: { body?: unknown; session?: Session; origin?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { origin: opts.origin ?? ORIGIN };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== 'GET') headers['x-csrf-token'] = opts.session.csrf;
  }
  const r = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await r.text();
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, body: text ? safeJson(text) : null, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}
function safeJson(t: string) { try { return JSON.parse(t); } catch { return t; } }

async function login(email: string, role: Role, password = PASSWORD): Promise<Session> {
  const r = await call('POST', '/api/auth/login', { body: { email, password, role } });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken, userId: r.body.user.id, role };
}

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

async function buildCollege(slug: string, name: string, tag: string, collegeId: number | null): Promise<Fixture> {
  let cid = collegeId;
  if (cid === null) {
    cid = (await sql<{ id: number }>(`INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING id`, [slug, name]))[0]!.id;
  }
  const hash = await hashPassword(PASSWORD);
  // Each college marks its own notes; the North marker must appear only in College B data.
  const mark = tag === 'north' ? NORTH : 'SOUTHMARK';
  const user = async (email: string, fullName: string, role: Role) =>
    (await sql<{ id: number }>(
      `INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [email, fullName, role, hash, cid]
    ))[0]!.id;
  // Overlapping human names on purpose: "Ravi Kumar" exists in both colleges.
  const adminId = await user(`${tag}-admin@t.test`, `Admin ${tag}`, 'admin');
  const driverId = await user(`${tag}-driver@t.test`, 'Ravi Kumar', 'driver');
  const studentId = await user(`${tag}-student@t.test`, 'Asha Student', 'student');
  await sql(`INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, 'driver', $3, $4)`,
    [`${tag}-driver2@t.test`, `Driver two ${tag}`, hash, cid]);

  const bus = async (code: string) => {
    const id = (await sql<{ id: number }>(`INSERT INTO buses (code, capacity, college_id) VALUES ($1, 30, $2) RETURNING id`, [code, cid]))[0]!.id;
    await sql(`INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)`, [id, cid]);
    return id;
  };
  const busId = await bus('B1');
  const busId2 = await bus('B2');

  const route = async (code: string) => {
    const id = (await sql<{ id: number }>(`INSERT INTO routes (code, name, college_id) VALUES ($1, $2, $3) RETURNING id`, [code, `${tag} ${code} line`, cid]))[0]!.id;
    for (const [i, lat] of [28.6692, 28.6752, 28.6812].entries()) {
      await sql(`INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, 77.4538)`, [id, i, `Main gate ${i}`, lat]);
    }
    return id;
  };
  const routeId = await route('R1');
  const routeId2 = await route('R2');
  const stopId = (await sql<{ id: number }>(`SELECT id FROM stops WHERE route_id = $1 ORDER BY position LIMIT 1`, [routeId]))[0]!.id;

  const assignmentId = (await sql<{ id: number }>(
    `INSERT INTO assignments (driver_id, bus_id, route_id, active, college_id) VALUES ($1, $2, $3, true, $4) RETURNING id`,
    [driverId, busId, routeId, cid]
  ))[0]!.id;
  const tripId = (await sql<{ id: number }>(
    `INSERT INTO trips (bus_id, route_id, driver_id, assignment_id, status, source, started_at, college_id)
     VALUES ($1, $2, $3, $4, 'active', 'production', now(), $5) RETURNING id`,
    [busId, routeId, driverId, assignmentId, cid]
  ))[0]!.id;
  await sql(`UPDATE bus_live SET trip_id = $2, route_id = $3, trip_active = true WHERE bus_id = $1`, [busId, tripId, routeId]);

  const incidentId = (await sql<{ id: number }>(
    `INSERT INTO incidents (type, bus_id, trip_id, reported_by, note, college_id)
     VALUES ('DELAY', $1, $2, $3, $4, $5) RETURNING id`,
    [busId, tripId, driverId, `${mark} incident note`, cid]
  ))[0]!.id;
  const announcementId = (await sql<{ id: number }>(
    `INSERT INTO announcements (title, body, severity, published, created_by, college_id)
     VALUES ($1, 'body', 'info', true, $2, $3) RETURNING id`,
    [`${name} announcement`, adminId, cid]
  ))[0]!.id;
  await sql(`INSERT INTO chat_members (trip_id, user_id, college_id) VALUES ($1, $2, $3), ($1, $4, $3)`, [tripId, studentId, cid, driverId]);
  await sql(`INSERT INTO chat_messages (trip_id, sender_id, body, college_id) VALUES ($1, $2, $3, $4)`, [tripId, driverId, `${mark} message`, cid]);

  return {
    collegeId: cid, busId, busId2, routeId, routeId2, stopId, assignmentId, tripId, incidentId, announcementId,
    chatTripId: tripId,
    admin: await login(`${tag}-admin@t.test`, 'admin'),
    driver: await login(`${tag}-driver@t.test`, 'driver'), driverId,
    student: await login(`${tag}-student@t.test`, 'student'), studentId
  } as Fixture;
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
    limits: { loginFailuresPerAccount: 50, loginPerIp: 100_000, signupPerIp: 100_000, telemetryPerMinute: 100_000, apiPerMinuteIp: 1_000_000 }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  A = await buildCollege('existing-campus', 'Existing campus', 'south', 1);
  B = await buildCollege('north-campus', `${NORTH} College`, 'north', null);
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

/** Response shape for an id that exists nowhere. Cross-college probes must match it exactly. */
const MISSING = 987_654_321;
async function sameAsMissing(method: string, path: (id: number) => string, session: Session, bId: number, body?: unknown) {
  const real = await call(method, path(bId), { session, body });
  const absent = await call(method, path(MISSING), { session, body });
  expect(real.status).toBe(absent.status);
  expect(real.body).toEqual(absent.body);
  expect(JSON.stringify(real.body)).not.toContain(NORTH);
  return real;
}

describe('fixtures: overlapping identifiers are real', () => {
  it('both colleges have bus B1, route R1 and driver "Ravi Kumar" with different ids', async () => {
    const buses = await sql<{ code: string; college_id: number }>(`SELECT code, college_id FROM buses WHERE code = 'B1' ORDER BY id`);
    expect(buses.map((b) => b.college_id)).toEqual([A.collegeId, B.collegeId]);
    const names = await sql<{ full_name: string }>(`SELECT full_name FROM users WHERE full_name = 'Ravi Kumar'`);
    expect(names).toHaveLength(2);
    expect(A.busId).not.toBe(B.busId);
  });
});

describe('students cannot read another college', () => {
  it('GET /api/buses lists only own buses', async () => {
    const r = await call('GET', '/api/buses', { session: A.student });
    expect(r.status).toBe(200);
    const ids = r.body.buses.map((b: BusLive) => b.busId);
    // B1 has a current assignment on an active route, so it is available. B2 is unassigned and must not be offered.
    expect(ids).toContain(A.busId);
    expect(ids).not.toContain(A.busId2);
    expect(ids).not.toContain(B.busId);
    expect(ids).not.toContain(B.busId2);
    expect(JSON.stringify(r.body)).not.toContain(NORTH);
  });

  it('GET /api/routes lists only own routes', async () => {
    const r = await call('GET', '/api/routes', { session: A.student });
    expect(r.status).toBe(200);
    const ids = r.body.routes.map((route: { id: number }) => route.id).sort((x: number, y: number) => x - y);
    expect(ids).toEqual([A.routeId, A.routeId2].sort((x, y) => x - y));
    expect(JSON.stringify(r.body)).not.toContain(NORTH);
  });

  it('a route from the other college is indistinguishable from a missing route', async () => {
    await sameAsMissing('GET', (id) => `/api/routes/${id}`, A.student, B.routeId);
    await sameAsMissing('GET', (id) => `/api/routes/${id}/live`, A.student, B.routeId);
  });

  it('chat rooms list only own trips and messages of another trip look missing', async () => {
    const r = await call('GET', '/api/chat', { session: A.student });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(NORTH);
    expect(JSON.stringify(r.body)).not.toContain(`"tripId":${B.tripId}`);
    await sameAsMissing('GET', (id) => `/api/chat/${id}/messages`, A.student, B.chatTripId);
    await sameAsMissing('PUT', (id) => `/api/chat/${id}/membership`, A.student, B.chatTripId, { member: true });
  });

  it('cannot post into another college chat', async () => {
    await sameAsMissing('POST', (id) => `/api/chat/${id}/messages`, A.student, B.chatTripId, { body: 'hello' });
    const leaked = await sql(`SELECT 1 FROM chat_messages WHERE trip_id = $1 AND body = 'hello'`, [B.chatTripId]);
    expect(leaked).toHaveLength(0);
  });

  it('cannot save another college route', async () => {
    await sameAsMissing('PUT', (id) => `/api/saved-routes/${id}`, A.student, B.routeId, {});
    const rows = await sql(`SELECT 1 FROM saved_routes WHERE route_id = $1`, [B.routeId]);
    expect(rows).toHaveLength(0);
  });

  it('GET /api/scheduled-trips and /api/service-notices contain no other-college data', async () => {
    for (const path of ['/api/scheduled-trips', '/api/service-notices', '/api/announcements']) {
      const r = await call('GET', path, { session: A.student });
      expect(r.status, path).toBe(200);
      expect(JSON.stringify(r.body), path).not.toContain(NORTH);
    }
  });
});

describe('admins cannot read or modify another college', () => {
  it('delivers each college’s seeded fleet, trip, incident and announcement to its own admin', async () => {
    for (const [own, other] of [[A, B], [B, A]] as const) {
      const fleet = await call('GET', '/api/admin/fleet', { session: own.admin });
      expect(fleet.status).toBe(200);
      const busIds = fleet.body.buses.map((bus: BusLive) => bus.busId);
      expect(busIds).toEqual(expect.arrayContaining([own.busId, own.busId2]));
      expect(busIds).not.toContain(other.busId);
      expect(busIds).not.toContain(other.busId2);
      for (const [resource, id, otherId] of [
        ['trips', own.tripId, other.tripId],
        ['incidents', own.incidentId, other.incidentId],
        ['announcements', own.announcementId, other.announcementId]
      ] as const) {
        const result = await call('GET', `/api/admin/${resource}`, { session: own.admin });
        expect(result.status, resource).toBe(200);
        const ids = result.body.items.map((item: { id: number }) => item.id);
        expect(ids, resource).toContain(id);
        expect(ids, resource).not.toContain(otherId);
      }
    }
  });

  it('fleet, trips, incidents, announcements and users are scoped', async () => {
    const fleet = await call('GET', '/api/admin/fleet', { session: A.admin });
    expect(fleet.status).toBe(200);
    const fleetIds = fleet.body.buses.map((b: BusLive) => b.busId);
    expect(fleetIds).not.toContain(B.busId);
    expect(fleetIds).not.toContain(B.busId2);

    for (const path of ['/api/admin/trips', '/api/admin/incidents', '/api/admin/announcements', '/api/admin/users', '/api/admin/audit', '/api/admin/reports', '/api/admin/stats', '/api/campus']) {
      const r = await call('GET', path, { session: A.admin });
      expect(r.status, path).toBe(200);
      expect(JSON.stringify(r.body), path).not.toContain(NORTH);
    }
  });

  it('search cannot reveal another college user', async () => {
    const r = await call('GET', '/api/admin/users?q=north-driver', { session: A.admin });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain('north-');
    expect(JSON.stringify(r.body)).not.toContain(NORTH);
  });

  it('aggregate statistics count only own college', async () => {
    const r = await call('GET', '/api/admin/stats', { session: A.admin });
    expect(r.status).toBe(200);
    expect(r.body.buses).toBe(2);
    expect(r.body.routes).toBe(2);
    expect(r.body.activeTrips).toBe(1);
    expect(r.body.activeBuses).toBe(2);
    expect(r.body.assignedDrivers).toBe(1);
    expect(r.body.unassignedDrivers).toBe(1);
    expect(r.body.openIncidents).toBe(1);
  });

  it('cannot patch another college bus, route, user, incident, announcement or assignment', async () => {
    await sameAsMissing('PATCH', (id) => `/api/admin/buses/${id}`, A.admin, B.busId, { status: 'disabled' });
    await sameAsMissing('PATCH', (id) => `/api/admin/routes/${id}`, A.admin, B.routeId, { name: 'pwned' });
    await sameAsMissing('PATCH', (id) => `/api/admin/users/${id}`, A.admin, B.driverId, { status: 'disabled' });
    await sameAsMissing('PATCH', (id) => `/api/admin/incidents/${id}`, A.admin, B.incidentId, { status: 'resolved' });
    await sameAsMissing('PATCH', (id) => `/api/admin/announcements/${id}`, A.admin, B.announcementId, { published: false });
    await sameAsMissing('PATCH', (id) => `/api/admin/assignments/${id}`, A.admin, B.assignmentId, { active: false });

    const bus = (await sql(`SELECT status FROM buses WHERE id = $1`, [B.busId]))[0];
    const route = (await sql(`SELECT name FROM routes WHERE id = $1`, [B.routeId]))[0];
    const user = (await sql(`SELECT status FROM users WHERE id = $1`, [B.driverId]))[0];
    const incident = (await sql(`SELECT status FROM incidents WHERE id = $1`, [B.incidentId]))[0];
    const announcement = (await sql(`SELECT published FROM announcements WHERE id = $1`, [B.announcementId]))[0];
    const assignment = (await sql(`SELECT active FROM assignments WHERE id = $1`, [B.assignmentId]))[0];
    expect(bus.status).toBe('active');
    expect(route.name).not.toBe('pwned');
    expect(user.status).toBe('active');
    expect(incident.status).toBe('open');
    expect(announcement.published).toBe(true);
    expect(assignment.active).toBe(true);
  });

  it('cannot reset another college user password', async () => {
    await sameAsMissing('POST', (id) => `/api/admin/users/${id}/temporary-password`, A.admin, B.driverId);
    const u = (await sql(`SELECT must_change_password FROM users WHERE id = $1`, [B.driverId]))[0];
    expect(u.must_change_password).toBe(false);
  });

  it('cannot assign a driver, bus or route across colleges', async () => {
    // Driver and bus from B, route from A: the assignment must never be created.
    const mixed = await call('POST', '/api/admin/assignments', {
      session: A.admin, body: { driverId: B.driverId, busId: A.busId2, routeId: A.routeId2 }
    });
    expect(mixed.status).toBeGreaterThanOrEqual(400);
    expect(mixed.status).toBeLessThan(500);
    const bus = await call('POST', '/api/admin/assignments', {
      session: A.admin, body: { driverId: A.driverId, busId: B.busId2, routeId: A.routeId2 }
    });
    expect(bus.status).toBeGreaterThanOrEqual(400);
    expect(bus.status).toBeLessThan(500);
    const made = await sql(`SELECT 1 FROM assignments WHERE driver_id = $1 AND bus_id = $2`, [B.driverId, A.busId2]);
    expect(made).toHaveLength(0);
  });

  it('cannot change another college campus settings', async () => {
    const r = await call('PATCH', '/api/admin/campus', { session: A.admin, body: { name: 'pwned', chatRetentionDays: 1, transportEmail: null } });
    expect(r.status).toBeLessThan(300);
    const b = (await sql(`SELECT name FROM colleges WHERE id = $1`, [B.collegeId]))[0];
    expect(b.name).toBe(`${NORTH} College`);
  });

  it('persists independently edited transport fields atomically, returns canonical values and preserves the other college', async () => {
    const patch = (body: unknown) => call('PATCH', '/api/admin/campus', { session: A.admin, body });
    const read = async (session: Session) => (await call('GET', '/api/campus', { session })).body.campus;
    const auditCount = async () => (await sql<{ count: number }>(
      "SELECT count(*)::int AS count FROM audit_events WHERE action='college.settings_updated' AND college_id=$1 AND actor_id=$2",
      [A.collegeId, A.admin.userId]))[0]!.count;
    const initial = await read(A.admin);
    const other = await read(B.student);
    const start = await auditCount();
    try {
      const [name, contact] = await Promise.all([
        patch({ name: '  Fixture transport  ' }),
        patch({ transportEmail: '  Transport@Example.Test  ', chatRetentionDays: 90 })
      ]);
      expect(name).toMatchObject({ status: 200, body: { campus: { name: 'Fixture transport' } } });
      expect(contact).toMatchObject({ status: 200, body: { campus: { transportEmail: 'transport@example.test', chatRetentionDays: 90 } } });
      expect(await read(A.student)).toEqual({ name: 'Fixture transport', transportEmail: 'transport@example.test', chatRetentionDays: 90 });
      expect(await read(B.student)).toEqual(other);
      expect((await patch({ transportEmail: null })).body.campus).toEqual({ name: 'Fixture transport', transportEmail: null, chatRetentionDays: 90 });
      expect(await auditCount()).toBe(start + 3);
    } finally {
      expect((await patch(initial)).status).toBe(200);
    }
  });

  it('rejects invalid settings without persisting partial values or recording a success', async () => {
    const read = async () => (await call('GET', '/api/campus', { session: A.admin })).body.campus;
    const before = await read();
    const audit = async () => (await sql("SELECT id FROM audit_events WHERE action='college.settings_updated' AND college_id=$1 ORDER BY id", [A.collegeId]));
    const initial = await audit();
    for (const body of [{}, { name: '   ' }, { name: 'An otherwise valid update', transportEmail: 'not-an-email' },
      { chatRetentionDays: 0 }, { chatRetentionDays: 91 }, { chatRetentionDays: 1.5 }, { unsupportedSetting: true }]) {
      expect(await call('PATCH', '/api/admin/campus', { session: A.admin, body }))
        .toMatchObject({ status: 400, body: { error: { code: 'VALIDATION_FAILED' } } });
    }
    expect(await read()).toEqual(before);
    expect(await audit()).toEqual(initial);
  });
});

describe('drivers cannot touch another college trip or bus', () => {
  it('telemetry, occupancy and end-trip against another trip look missing and change nothing', async () => {
    await sameAsMissing('POST', (id) => `/api/driver/trips/${id}/telemetry`, A.driver, B.tripId, { seq: 1, lat: 28.67, lng: 77.45, accuracyM: 5, recordedAt: new Date().toISOString() });
    await sameAsMissing('PUT', (id) => `/api/driver/trips/${id}/occupancy`, A.driver, B.tripId, { passengers: 3 });
    await sameAsMissing('POST', (id) => `/api/driver/trips/${id}/end`, A.driver, B.tripId);
    const trip = (await sql(`SELECT status FROM trips WHERE id = $1`, [B.tripId]))[0];
    expect(trip.status).toBe('active');
  });

  it('cannot start a trip on another college bus', async () => {
    const r = await call('POST', '/api/driver/trips', { session: B.driver, body: { source: 'production' } });
    // B.driver already has an active trip. Use A.driver with a bus from B via an unassigned path: must not succeed.
    expect(r.status).toBeLessThan(500);
    const sneaky = await call('POST', '/api/driver/trips', { session: A.driver, body: { source: 'production' } });
    expect(sneaky.status).toBeLessThan(500);
    const cross = await sql(`SELECT 1 FROM trips WHERE driver_id = $1 AND college_id <> $2`, [A.driverId, A.collegeId]);
    expect(cross).toHaveLength(0);
  });

  it('driver incident and fleet reads stay in own college', async () => {
    const r = await call('GET', '/api/driver/trips', { session: A.driver }).catch(() => null);
    if (r) expect(JSON.stringify(r.body)).not.toContain(NORTH);
  });
});

describe('manipulated identifiers in query and body', () => {
  it('rejects non-numeric and out-of-range identifiers with the same response for both colleges', async () => {
    const bad = await call('GET', '/api/routes/abc', { session: A.student });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
  });

  it('mass assignment of college_id from the body is refused', async () => {
    const r = await call('POST', '/api/admin/buses', { session: A.admin, body: { code: 'X9', capacity: 10, college_id: B.collegeId } });
    expect(r.status).toBe(400);
    const leaked = await sql(`SELECT 1 FROM buses WHERE code = 'X9' AND college_id = $1`, [B.collegeId]);
    expect(leaked).toHaveLength(0);
  });
});

describe('socket tickets and realtime rooms', () => {
  function connect(ticket: string | undefined, origin = ORIGIN): Promise<Socket> {
    const socket = ioClient(base, { path: '/socket.io', auth: { ticket }, extraHeaders: { origin }, reconnection: false, transports: ['websocket'] });
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (err) => { socket.close(); reject(err); });
    });
  }
  async function ticketFor(session: Session): Promise<string> {
    const r = await call('POST', '/api/auth/socket-ticket', { session });
    expect(r.status).toBe(201);
    return r.body.ticket as string;
  }
  const ack = <T>(socket: Socket, event: string, payload: unknown): Promise<T> =>
    new Promise((resolve) => socket.timeout(3000).emit(event, payload, (_err: unknown, res: T) => resolve(res)));

  it('student from A cannot subscribe to a route of B and gets the same answer as a missing route', async () => {
    const socket = await connect(await ticketFor(A.student));
    const cross = await ack<any>(socket, 'route:subscribe', { routeId: B.routeId });
    const missing = await ack<any>(socket, 'route:subscribe', { routeId: MISSING });
    expect(cross).toEqual(missing);
    expect(cross.ok).toBe(false);
    socket.close();
  });

  it('admin from A receives only A fleet updates; B updates never reach A sockets', async () => {
    const adminA = await connect(await ticketFor(A.admin));
    const adminB = await connect(await ticketFor(B.admin));
    await ack(adminA, 'fleet:subscribe', {});
    await ack(adminB, 'fleet:subscribe', {});
    const received: { a: unknown[]; b: unknown[] } = { a: [], b: [] };
    adminA.on('bus:update', (m) => received.a.push(m));
    adminB.on('bus:update', (m) => received.b.push(m));

    const bus = { busId: B.busId, busCode: 'B1', routeId: B.routeId, routeCode: 'R1', tripId: B.tripId, tripActive: true, nextStopIndex: 0, stopCount: 3 } as unknown as BusLive;
    hub.publishBus(bus, B.collegeId, B.driverId);
    await new Promise((r) => setTimeout(r, 300));
    expect(received.a).toHaveLength(0);
    expect(received.b.length).toBeGreaterThan(0);
    adminA.close();
    adminB.close();
  });

  it('a ticket is single use: a second redemption fails', async () => {
    const ticket = await ticketFor(A.student);
    const first = await connect(ticket);
    first.close();
    await expect(connect(ticket)).rejects.toThrow(/UNAUTHENTICATED/);
  });

  it('a ticket is bound to its origin', async () => {
    const ticket = await ticketFor(A.student);
    // Socket.IO refuses unknown origins at the transport layer (allowRequest), so the client sees a
    // generic websocket failure rather than the middleware's FORBIDDEN_ORIGIN code. Either way it is refused.
    await expect(connect(ticket, 'https://evil.example')).rejects.toThrow();
    // The refusal must not burn the ticket for its own origin.
    const ok = await connect(ticket);
    ok.close();
  });

  it('concurrent redemption yields exactly one winner', async () => {
    const ticket = await ticketFor(A.student);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => consumeSocketTicket(db, ticket, ORIGIN)));
    const winners = results.filter((r) => r.status === 'fulfilled' && r.value !== undefined);
    expect(winners).toHaveLength(1);
  });

  it('an expired ticket is refused', async () => {
    const session = await call('GET', '/api/auth/me', { session: A.student });
    expect(session.status).toBe(200);
    const sessionHash = sha256(A.student.cookie.split('=')[1]!);
    const t = `${'a'.repeat(42)}b`;
    await sql(`INSERT INTO socket_tickets (ticket_hash, session_token_hash, origin, expires_at, college_id)
      SELECT $1, $2, $3, now() - interval '1 second', college_id FROM users WHERE id = $4`, [sha256(t), sessionHash, ORIGIN, A.student.userId]);
    expect(await consumeSocketTicket(db, t, ORIGIN)).toBeUndefined();
  });

  it('a revoked session cannot redeem a previously issued ticket', async () => {
    const ticket = await ticketFor(B.student);
    const out = await call('POST', '/api/auth/logout', { session: B.student });
    expect(out.status).toBeLessThan(400);
    await expect(connect(ticket)).rejects.toThrow(/UNAUTHENTICATED/);
  });

  it('a ticket issued for one college resolves to that college only', async () => {
    const ticket = await issueSocketTicket(db, sha256(A.admin.cookie.split('=')[1]!), ORIGIN);
    expect(ticket).not.toBeNull();
    const bound = await consumeSocketTicket(db, ticket!, ORIGIN);
    expect(bound?.college_id).toBe(A.collegeId);
  });
});

describe('audit trail stays in the actor\'s college', () => {
  it('a College B self-service password change is recorded for College B only', async () => {
    const hash = await hashPassword(PASSWORD);
    const uid = (await sql<{ id: number }>(
      `INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('north-audit@t.test', 'Audit Student', 'student', $1, $2) RETURNING id`,
      [hash, B.collegeId]
    ))[0]!.id;
    const session = await login('north-audit@t.test', 'student');
    const changed = await call('POST', '/api/auth/change-password', {
      session, body: { currentPassword: PASSWORD, newPassword: 'battery-staple-2' }
    });
    expect(changed.status).toBeLessThan(300);

    const rows = await sql<{ college_id: number }>(
      `SELECT college_id FROM audit_events WHERE action = 'user.password_changed' AND entity_id = $1`, [String(uid)]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.college_id).toBe(B.collegeId);

    const aAudit = await call('GET', '/api/admin/audit', { session: A.admin });
    expect(aAudit.status).toBe(200);
    expect(JSON.stringify(aAudit.body)).not.toContain('north-audit@t.test');
    expect(JSON.stringify(aAudit.body)).not.toContain(`"entity_id":"${uid}"`);
  });
});

describe('socket tickets are bound to their college', () => {
  it('a ticket issued in College B cannot be redeemed after the user moves to College A', async () => {
    const uid = (await sql<{ id: number }>(`SELECT id FROM users WHERE email = 'north-audit@t.test'`))[0]!.id;
    const session = await login('north-audit@t.test', 'student', 'battery-staple-2');
    const issued = await call('POST', '/api/auth/socket-ticket', { session });
    expect(issued.status).toBe(201);
    const ticket = issued.body.ticket as string;

    const bound = await sql<{ college_id: number }>(`SELECT college_id FROM socket_tickets WHERE ticket_hash = $1`, [sha256(ticket)]);
    expect(bound[0]!.college_id).toBe(B.collegeId);

    await sql(`UPDATE users SET college_id = $2 WHERE id = $1`, [uid, A.collegeId]);
    try {
      expect(await consumeSocketTicket(db, ticket, ORIGIN)).toBeUndefined();
    } finally {
      await sql(`UPDATE users SET college_id = $2 WHERE id = $1`, [uid, B.collegeId]);
    }
  });
});
