// Phase 3 regression tests: reversible deletion of buses and announcements.
// These run against PostgreSQL (TEST_DATABASE_URL), like the other integration suites.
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

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const proxyKey = randomBytes(32).toString('hex');
const PASSWORD = 'correct-horse-1';
const PLATFORM_MFA_KEY_B64 = randomBytes(32).toString('base64');

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;
let adminId = 0;
let driverId = 0;
let otherCollegeId = 0;
let otherAdminCookie = '';
let otherAdminCsrf = '';
let adminCookie = '';
let adminCsrf = '';
let studentCookie = '';

interface Res {
  status: number;
  body: any;
  cookie?: string;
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
  return { status: r.status, body, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

async function login(email: string, role: 'admin' | 'student' | 'driver'): Promise<{ cookie: string; csrf: string }> {
  const r = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD, role } });
  if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken };
}

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

/** The error code is the stable part of an API error; match it without depending on the envelope shape. */
const codeOf = (body: unknown) => JSON.stringify(body);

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
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
  const app = createApp({
    config,
    db,
    hub,
    releaseRevision: randomBytes(20).toString('hex'),
    limits: { loginFailuresPerAccount: 5, loginPerIp: 10_000, signupPerIp: 10_000, telemetryPerMinute: 100_000, apiPerMinuteIp: 1_000_000 }
  });
  httpServer.on('request', app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  const hash = await hashPassword(PASSWORD);
  adminId = (await sql<{ id: number }>(
    "INSERT INTO users (email, full_name, role, password_hash) VALUES ('admin@t.test', 'Admin', 'admin', $1) RETURNING id", [hash]))[0]!.id;
  driverId = (await sql<{ id: number }>(
    "INSERT INTO users (email, full_name, role, password_hash) VALUES ('d1@t.test', 'Driver 1', 'driver', $1) RETURNING id", [hash]))[0]!.id;
  await sql("INSERT INTO users (email, full_name, role, password_hash) VALUES ('s1@t.test', 'Student 1', 'student', $1)", [hash]);
  for (const code of ['A1', 'A2', 'A3']) {
    const b = await sql<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 30) RETURNING id', [code]);
    await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [b[0]!.id]);
  }
  const r = await sql<{ id: number }>("INSERT INTO routes (code, name) VALUES ('RX', 'RX') RETURNING id");
  for (const [i, lat] of [28.6692, 28.6752, 28.6812].entries()) {
    await sql('INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, 77.4538)', [r[0]!.id, i, `S${i}`, lat]);
  }

  // A second college with its own administrator and bus, used to prove cross-college isolation.
  otherCollegeId = (await sql<{ id: number }>("INSERT INTO colleges (slug, name) VALUES ('other-college', 'Other College') RETURNING id"))[0]!.id;
  await sql(
    "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('admin2@t.test', 'Other Admin', 'admin', $1, $2)",
    [hash, otherCollegeId]
  );
  await sql('INSERT INTO buses (code, capacity, college_id) VALUES ($1, 30, $2)', ['OTHER-1', otherCollegeId]);

  const a = await login('admin@t.test', 'admin');
  adminCookie = a.cookie;
  adminCsrf = a.csrf;
  const s = await login('s1@t.test', 'student');
  studentCookie = s.cookie;
  const o = await login('admin2@t.test', 'admin');
  otherAdminCookie = o.cookie;
  otherAdminCsrf = o.csrf;
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

const busId = async (code: string) => (await sql<{ id: number }>('SELECT id FROM buses WHERE code = $1', [code]))[0]!.id;
const adminBusList = async (archived: boolean) => {
  const r = await call('GET', `/api/admin/buses?limit=100&offset=0${archived ? '&archived=1' : ''}`, { cookie: adminCookie });
  return (r.body.items as { code: string }[]).map((b) => b.code);
};

describe('bus deletion', () => {
  it('archives an idle bus, removes it from the fleet and keeps its record and audit trail', async () => {
    const id = await busId('A1');
    const r = await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(200);
    expect(await adminBusList(false)).not.toContain('A1');
    expect(await adminBusList(true)).toContain('A1');
    const row = (await sql<{ archived_at: Date | null; archived_by: number | null }>('SELECT archived_at, archived_by FROM buses WHERE id = $1', [id]))[0]!;
    expect(row.archived_at).not.toBeNull();
    expect(row.archived_by).toBe(adminId);
    const audit = await sql('SELECT 1 FROM audit_events WHERE action = $1 AND entity_id = $2', ['bus.archived', String(id)]);
    expect(audit).toHaveLength(1);
  });

  it('refuses deletion while the bus is assigned to a driver', async () => {
    const id = await busId('A2');
    const route = (await sql<{ id: number }>("SELECT id FROM routes WHERE code = 'RX'"))[0]!.id;
    const [asg] = await sql<{ id: number }>('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3) RETURNING id', [driverId, id, route]);
    const r = await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(409);
    expect(codeOf(r.body)).toContain('BUS_ASSIGNED');
    expect((await sql('SELECT archived_at FROM buses WHERE id = $1', [id]))[0].archived_at).toBeNull();
    await sql('UPDATE assignments SET active = false, ended_at = now() WHERE id = $1', [asg!.id]);
  });

  it('refuses deletion while a trip is running on the bus', async () => {
    const id = await busId('A3');
    const route = (await sql<{ id: number }>("SELECT id FROM routes WHERE code = 'RX'"))[0]!.id;
    const [asg] = await sql<{ id: number }>('INSERT INTO assignments (driver_id, bus_id, route_id, active, ended_at) VALUES ($1, $2, $3, false, now()) RETURNING id', [driverId, id, route]);
    const [trip] = await sql<{ id: number }>(
      "INSERT INTO trips (assignment_id, driver_id, bus_id, route_id, source, status) VALUES ($1, $2, $3, $4, 'production', 'active') RETURNING id",
      [asg!.id, driverId, id, route]
    );
    const r = await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(409);
    expect(codeOf(r.body)).toContain('TRIP_ACTIVE');
    expect((await sql('SELECT archived_at FROM buses WHERE id = $1', [id]))[0].archived_at).toBeNull();
    // Check the same persisted trip and GPS sample across a real archive/restore cycle.
    await sql("UPDATE trips SET status = 'ended', ended_at = now() WHERE id = $1", [trip!.id]);
    await sql(`INSERT INTO telemetry_samples (trip_id, seq, lat, lng, accuracy_m, recorded_at, source)
               VALUES ($1, 1, 28, 77, 5, now(), 'production')`, [trip!.id]);
    const history = () => sql(`SELECT t.id, t.status, t.assignment_id, t.ended_at, s.id AS sample_id, s.seq, s.lat, s.lng
                                FROM trips t JOIN telemetry_samples s ON s.trip_id = t.id WHERE t.id = $1`, [trip!.id]);
    const before = await history();
    expect(before).toHaveLength(1);
    expect((await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf })).status).toBe(200);
    expect(await history()).toEqual(before);
    expect((await call('POST', `/api/admin/buses/${id}/restore`, { cookie: adminCookie, csrf: adminCsrf })).status).toBe(200);
    expect(await history()).toEqual(before);
  });

  it('restores a deleted bus to the active list, and refuses to restore one that is not deleted', async () => {
    const id = await busId('A1');
    const restored = await call('POST', `/api/admin/buses/${id}/restore`, { cookie: adminCookie, csrf: adminCsrf });
    expect(restored.status).toBe(200);
    expect(await adminBusList(false)).toContain('A1');
    const again = await call('POST', `/api/admin/buses/${id}/restore`, { cookie: adminCookie, csrf: adminCsrf });
    expect(again.status).toBe(409);
    expect(codeOf(again.body)).toContain('NOT_ARCHIVED');
  });

  it('prevents a college administrator from deleting a bus that belongs to another college', async () => {
    const otherBus = await busId('OTHER-1');
    const r = await call('DELETE', `/api/admin/buses/${otherBus}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(404);
    const row = (await sql<{ archived_at: Date | null; college_id: number }>('SELECT archived_at, college_id FROM buses WHERE id = $1', [otherBus]))[0]!;
    expect(row.archived_at).toBeNull();
    expect(row.college_id).toBe(otherCollegeId);
    // The other college's administrator can still see and delete its own bus.
    const own = await call('DELETE', `/api/admin/buses/${otherBus}`, { cookie: otherAdminCookie, csrf: otherAdminCsrf });
    expect(own.status).toBe(200);
  });

  it('rejects a second deletion of the same bus', async () => {
    const id = await busId('A1');
    await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf });
    const again = await call('DELETE', `/api/admin/buses/${id}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(again.status).toBe(409);
    expect(codeOf(again.body)).toContain('ALREADY_ARCHIVED');
    await call('POST', `/api/admin/buses/${id}/restore`, { cookie: adminCookie, csrf: adminCsrf });
  });
});

describe('announcement archival', () => {
  let annId = 0;

  it('creates an announcement that students can see', async () => {
    const r = await call('POST', '/api/admin/announcements', { body: { title: 'Holiday', body: 'Buses run a reduced timetable.', severity: 'info' }, cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(201);
    annId = r.body.announcement.id;
    const student = await call('GET', '/api/announcements', { cookie: studentCookie });
    expect((student.body.items as { id: number }[]).map((a) => a.id)).toContain(annId);
  });

  it('archives it for students and administrators while keeping the record and audit entry', async () => {
    const r = await call('DELETE', `/api/admin/announcements/${annId}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(200);
    const student = await call('GET', '/api/announcements', { cookie: studentCookie });
    expect((student.body.items as { id: number }[]).map((a) => a.id)).not.toContain(annId);
    const live = await call('GET', '/api/admin/announcements?limit=100&offset=0', { cookie: adminCookie });
    expect((live.body.items as { id: number }[]).map((a) => a.id)).not.toContain(annId);
    const archived = await call('GET', '/api/admin/announcements?limit=100&offset=0&archived=1', { cookie: adminCookie });
    expect((archived.body.items as { id: number }[]).map((a) => a.id)).toContain(annId);
    expect(await sql('SELECT 1 FROM audit_events WHERE action = $1 AND entity_id = $2', ['announcement.archived', String(annId)])).toHaveLength(1);
  });

  it('refuses to change or archive an archived announcement again', async () => {
    const hidden = await call('PATCH', `/api/admin/announcements/${annId}`, { body: { published: false }, cookie: adminCookie, csrf: adminCsrf });
    expect(hidden.status).toBe(409);
    expect(codeOf(hidden.body)).toContain('ARCHIVED');
    const twice = await call('DELETE', `/api/admin/announcements/${annId}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(twice.status).toBe(409);
  });

  it('restores an archived announcement to students', async () => {
    const r = await call('POST', `/api/admin/announcements/${annId}/restore`, { cookie: adminCookie, csrf: adminCsrf });
    expect(r.status).toBe(200);
    const student = await call('GET', '/api/announcements', { cookie: studentCookie });
    expect((student.body.items as { id: number }[]).map((a) => a.id)).toContain(annId);
  });

  it('keeps platform-issued announcements unchanged by college administrators', async () => {
    const [platform] = await sql<{ id: number }>(
      "INSERT INTO announcements (title, body, severity, platform_created_by) VALUES ('Platform notice', 'Maintenance window tonight.', 'info', $1) RETURNING id",
      [adminId]
    );
    const del = await call('DELETE', `/api/admin/announcements/${platform!.id}`, { cookie: adminCookie, csrf: adminCsrf });
    expect(del.status).toBe(403);
    expect(codeOf(del.body)).toContain('PLATFORM_ANNOUNCEMENT');
    const patch = await call('PATCH', `/api/admin/announcements/${platform!.id}`, { body: { published: false }, cookie: adminCookie, csrf: adminCsrf });
    expect(patch.status).toBe(403);
    const list = await call('GET', '/api/admin/announcements?limit=100&offset=0', { cookie: adminCookie });
    const row = (list.body.items as { id: number; platformIssued: boolean }[]).find((a) => a.id === platform!.id);
    expect(row?.platformIssued).toBe(true);
    const stillPublished = (await sql<{ published: boolean; archived_at: Date | null }>('SELECT published, archived_at FROM announcements WHERE id = $1', [platform!.id]))[0]!;
    expect(stillPublished.published).toBe(true);
    expect(stillPublished.archived_at).toBeNull();
  });
});

describe('archival transaction invariants', () => {
  const admin = () => ({ cookie: adminCookie, csrf: adminCsrf });

  async function fixture(code: string) {
    const [bus] = await sql<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 30) RETURNING id', [code]);
    await sql('INSERT INTO bus_live (bus_id) VALUES ($1)', [bus!.id]);
    const email = `${code.toLowerCase()}@fixture.test`;
    const [driver] = await sql<{ id: number }>(
      "INSERT INTO users (email, full_name, role, password_hash) SELECT $1, $2, 'driver', password_hash FROM users WHERE id = $3 RETURNING id",
      [email, code, driverId]
    );
    const [route] = await sql<{ id: number }>("SELECT id FROM routes WHERE code = 'RX'");
    const id = bus!.id;
    return {
      id, email,
      archive: () => call('DELETE', `/api/admin/buses/${id}`, admin()),
      assign: () => call('POST', '/api/admin/assignments', { ...admin(), body: { busId: id, driverId: driver!.id, routeId: route!.id } })
    };
  }

  // Hold the normal bus lock until both requests have actually reached the database. Checking the
  // wait graph avoids relying on the scheduler or an arbitrary delay to manufacture overlap.
  async function raceOnBus(id: number, first: () => Promise<Res>, second: () => Promise<Res>) {
    const holder = await db.connect();
    const requests: Promise<Res>[] = [];
    try {
      await holder.query('BEGIN');
      const { rows: [owner] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query('SELECT id FROM buses WHERE id = $1 FOR UPDATE', [id]);
      for (const start of [first, second]) {
        requests.push(start());
        const deadline = Date.now() + 7_000;
        for (;;) {
          const [row] = await sql<{ n: number }>(`WITH RECURSIVE waiting(pid) AS (
            SELECT $1::int UNION SELECT s.pid FROM pg_stat_activity s JOIN waiting w
              ON w.pid = ANY(pg_blocking_pids(s.pid)) WHERE s.datname = current_database()
          ) SELECT (count(*)-1)::int AS n FROM waiting`, [owner!.pid]);
          if (row!.n >= requests.length) break;
          if (Date.now() >= deadline) throw new Error('Expected database requests to queue on the bus lock');
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
        }
      }
    } finally {
      try { await holder.query('ROLLBACK'); } finally { holder.release(); }
      await Promise.allSettled(requests);
    }
    return Promise.all(requests);
  }

  it.each([true, false])('serializes archival and assignment in either lock order (archive first: %s)', async (archiveFirst) => {
    const f = await fixture(archiveFirst ? 'RACE-AA' : 'RACE-AB');
    const [left, right] = await raceOnBus(f.id, archiveFirst ? f.archive : f.assign, archiveFirst ? f.assign : f.archive);
    expect([left!.status, right!.status]).toEqual([archiveFirst ? 200 : 201, 409]);
    expect(right!.body.error.code).toBe(archiveFirst ? 'BUS_ARCHIVED' : 'BUS_ASSIGNED');
    const [state] = await sql(`SELECT archived_at IS NOT NULL AS archived,
        (SELECT count(*)::int FROM assignments WHERE bus_id = b.id AND active) AS assigned FROM buses b WHERE b.id = $1`, [f.id]);
    expect(state).toEqual({ archived: archiveFirst, assigned: archiveFirst ? 0 : 1 });
    if (archiveFirst) {
      const edit = await call('PATCH', `/api/admin/buses/${f.id}`, { ...admin(), body: { capacity: 42 } });
      expect(edit.status).toBe(409);
      expect(edit.body.error.code).toBe('BUS_ARCHIVED');
      expect((await sql('SELECT capacity FROM buses WHERE id = $1', [f.id]))[0].capacity).toBe(30);
    }
  });

  it.each([true, false])('preserves the active assignment/trip during archival (start first: %s)', async (startFirst) => {
    const f = await fixture(startFirst ? 'RACE-TA' : 'RACE-TB');
    const driver = await login(f.email, 'driver');
    expect((await f.assign()).status).toBe(201);
    const start = () => call('POST', '/api/driver/trips', { ...driver, body: { source: 'production' } });
    const [left, right] = await raceOnBus(f.id, startFirst ? start : f.archive, startFirst ? f.archive : start);
    const [started, refused] = startFirst ? [left!, right!] : [right!, left!];
    expect(started.status).toBe(201);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe(startFirst ? 'TRIP_ACTIVE' : 'BUS_ASSIGNED');
    const [state] = await sql(`SELECT b.archived_at, a.active, t.id FROM buses b
      JOIN assignments a ON a.bus_id = b.id JOIN trips t ON t.assignment_id = a.id
      WHERE b.id = $1 AND t.status = 'active'`, [f.id]);
    expect(state).toEqual({ archived_at: null, active: true, id: started.body.trip.id });
  });

  it('rolls back an archive, including the live version bump, when the audit write fails', async () => {
    const f = await fixture('AUDIT-FAIL');
    // This suite owns its isolated test schema. NOT VALID skips old rows but checks each new write.
    await sql("ALTER TABLE audit_events ADD CONSTRAINT archival_test_audit_failure CHECK (action <> 'bus.archived') NOT VALID");
    try {
      const rejected = await f.archive();
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe('VALIDATION_FAILED');
      const [state] = await sql('SELECT archived_at, archived_by, version FROM buses JOIN bus_live ON bus_id = buses.id WHERE buses.id = $1', [f.id]);
      expect(state).toEqual({ archived_at: null, archived_by: null, version: 0 });
      expect(await sql("SELECT id FROM audit_events WHERE action = 'bus.archived' AND entity_id = $1", [String(f.id)])).toHaveLength(0);
    } finally {
      await sql('ALTER TABLE audit_events DROP CONSTRAINT archival_test_audit_failure');
    }
    expect((await f.archive()).status).toBe(200);
  });
});
