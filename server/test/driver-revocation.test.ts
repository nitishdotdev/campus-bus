import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import pg from 'pg';
import type { Role } from '@campusbus/shared';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';

/**
 * Driver assignment revocation over live sockets, in two colleges.
 * A driver whose assignment is released must lose the route subscription, must be told about the
 * release, and must not regain access by reconnecting. The second driver takes over the same bus
 * and the first driver must see none of the new driver's protected updates.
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

interface Session { cookie: string; csrf: string }
interface College {
  name: string; collegeId: number;
  admin: Session;
  driver1: { id: number; session: Session; busId: number; routeId: number };
  driver2: { id: number; session: Session };
  busId2: number;
  otherRouteId: number;
}
let south: College;
let north: College;

async function call(method: string, path: string, opts: { body?: unknown; session?: Session } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.session) {
    headers.cookie = opts.session.cookie;
    if (method !== 'GET') headers['x-csrf-token'] = opts.session.csrf;
  }
  const r = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, body, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

async function login(email: string, role: Role): Promise<Session> {
  const r = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD, role } });
  if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status}`);
  return { cookie: r.cookie!, csrf: r.body.csrfToken };
}

async function ticketFor(session: Session): Promise<string> {
  const r = await call('POST', '/api/auth/socket-ticket', { session, body: {} });
  if (r.status !== 201) throw new Error(`ticket failed: ${r.status}`);
  return r.body.ticket as string;
}

function connectSocket(ticket: string): Promise<Socket> {
  const socket = ioClient(base, {
    path: '/socket.io', auth: { ticket }, extraHeaders: { origin: ORIGIN }, reconnection: false, transports: ['websocket']
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => { socket.close(); reject(err); });
  });
}

const ack = (socket: Socket, event: string, payload: unknown) =>
  new Promise<any>((resolve) => socket.emit(event, payload, resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

async function buildCollege(tag: string, slug: string, name: string, existingId: number | null): Promise<College> {
  let collegeId = existingId;
  if (collegeId === null) {
    collegeId = (await sql<{ id: number }>('INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING id', [slug, name]))[0]!.id;
  }
  const hash = await hashPassword(PASSWORD);
  const user = async (email: string, fullName: string, role: Role) =>
    (await sql<{ id: number }>(
      'INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [email, fullName, role, hash, collegeId]
    ))[0]!.id;
  await user(`${tag}-admin@x.test`, `Admin ${tag}`, 'admin');
  const d1 = await user(`${tag}-d1@x.test`, `Driver one ${tag}`, 'driver');
  const d2 = await user(`${tag}-d2@x.test`, `Driver two ${tag}`, 'driver');
  const bus = async (code: string) => {
    const id = (await sql<{ id: number }>('INSERT INTO buses (code, capacity, college_id) VALUES ($1, 30, $2) RETURNING id', [code, collegeId]))[0]!.id;
    await sql('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [id, collegeId]);
    return id;
  };
  const route = async (code: string) =>
    (await sql<{ id: number }>('INSERT INTO routes (code, name, college_id) VALUES ($1, $1, $2) RETURNING id', [code, collegeId]))[0]!.id;
  const busId1 = await bus(`${tag.toUpperCase()}-1`);
  const busId2 = await bus(`${tag.toUpperCase()}-2`);
  const routeId = await route(`${tag.toUpperCase()}-R1`);
  const otherRouteId = await route(`${tag.toUpperCase()}-R2`);
  return {
    name: tag, collegeId,
    admin: await login(`${tag}-admin@x.test`, 'admin'),
    driver1: { id: d1, session: await login(`${tag}-d1@x.test`, 'driver'), busId: busId1, routeId },
    driver2: { id: d2, session: await login(`${tag}-d2@x.test`, 'driver') },
    busId2, otherRouteId
  };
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

  const existing = (await sql<{ id: number }>("SELECT id FROM colleges WHERE slug = 'existing-campus'"))[0]?.id ?? null;
  south = await buildCollege('south', 'existing-campus', 'Existing campus', existing);
  north = await buildCollege('north', 'north-campus', 'North campus', null);
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

function lifecycle(label: () => string, college: () => College, other: () => College) {
  it(`${label()}: a released driver is told, loses the route and cannot regain it`, async () => {
    const c = college();
    const { driver1, driver2, busId2 } = c;
    const admin = c.admin;

    // 1. The first driver receives an assignment and subscribes to the route.
    const assigned = await call('POST', '/api/admin/assignments', {
      body: { driverId: driver1.id, busId: driver1.busId, routeId: driver1.routeId }, session: admin
    });
    expect(assigned.status).toBe(201);
    const socket1 = await connectSocket(await ticketFor(driver1.session));
    const sub1 = await ack(socket1, 'route:subscribe', { routeId: driver1.routeId });
    expect(sub1.ok).toBe(true);
    const events1: { event: string; payload: any; at: number }[] = [];
    for (const event of ['bus:update', 'assignment:released', 'assignment:assigned']) {
      socket1.on(event, (payload: any) => events1.push({ event, payload, at: Date.now() }));
    }

    // 2. The admin releases the assignment. The driver must be told and must leave the route.
    const ended = await call('PATCH', `/api/admin/assignments/${assigned.body.assignmentId}`, { body: { active: false }, session: admin });
    expect(ended.status).toBe(200);
    await wait(300);
    const released = events1.find((e) => e.event === 'assignment:released');
    expect(released?.payload).toEqual({ routeId: driver1.routeId });

    const resub = await ack(socket1, 'route:subscribe', { routeId: driver1.routeId });
    expect(resub.ok).toBe(false);
    expect(resub.error.code).toBe('NOT_FOUND');

    // 3. A second driver takes the same bus. The first driver's session gets no new assignment.
    const next = await call('POST', '/api/admin/assignments', {
      body: { driverId: driver2.id, busId: driver1.busId, routeId: driver1.routeId }, session: admin
    });
    expect(next.status).toBe(201);
    const socket2 = await connectSocket(await ticketFor(driver2.session));
    const sub2 = await ack(socket2, 'route:subscribe', { routeId: driver1.routeId });
    expect(sub2.ok).toBe(true);
    expect(sub2.buses.find((b: any) => b.busId === driver1.busId)?.driverName).toBeTruthy();

    // 4. The second driver starts a trip and publishes location. The first driver must see none of it.
    const started = await call('POST', '/api/driver/trips', { body: {}, session: driver2.session });
    expect(started.status).toBe(201);
    const mark = events1.length;
    await call('POST', `/api/driver/trips/${started.body.trip.id}/telemetry`, {
      session: driver2.session,
      body: { seq: 1, lat: 28.6752, lng: 77.4538, accuracyM: 5, recordedAt: new Date(Date.now() - 1000).toISOString() }
    });
    await wait(300);
    const leaked = events1.slice(mark).filter((e) => e.event === 'bus:update');
    expect(leaked).toEqual([]);

    const repeatedEnd = await call('PATCH', `/api/admin/assignments/${assigned.body.assignmentId}`, {
      body: { active: false }, session: admin
    });
    expect(repeatedEnd.status).toBe(200);
    const stillRunning = await sql<{ status: string }>('SELECT status FROM trips WHERE id = $1', [started.body.trip.id]);
    expect(stillRunning[0]?.status).toBe('active');

    // 5. The first driver cannot send telemetry or start a trip with the released assignment.
    const tripAttempt = await call('POST', '/api/driver/trips', { body: {}, session: driver1.session });
    expect(tripAttempt.status).toBe(409);
    expect(tripAttempt.body.error.code).toBe('NO_ASSIGNMENT');

    // 6. Reconnecting with a fresh ticket does not restore the subscription.
    const reconnect = await connectSocket(await ticketFor(driver1.session));
    const reSub = await ack(reconnect, 'route:subscribe', { routeId: driver1.routeId });
    expect(reSub.ok).toBe(false);
    expect(reSub.error.code).toBe('NOT_FOUND');

    // 7. Subscribing to a route the driver was never assigned to is refused.
    const foreign = await ack(reconnect, 'route:subscribe', { routeId: c.otherRouteId });
    expect(foreign.ok).toBe(false);

    // 8. A driver in the other college cannot subscribe to this college's route.
    const o = other();
    const otherSocket = await connectSocket(await ticketFor(o.driver1.session));
    const crossCollege = await ack(otherSocket, 'route:subscribe', { routeId: driver1.routeId });
    expect(crossCollege.ok).toBe(false);

    for (const s of [socket1, socket2, reconnect, otherSocket]) s.close();
    await call('POST', `/api/driver/trips/${started.body.trip.id}/end`, { body: {}, session: driver2.session });
    void busId2;
  });
}

describe('driver assignment revocation over live sockets', () => {
  lifecycle(() => 'south', () => south, () => north);
  lifecycle(() => 'north', () => north, () => south);

  it('waits for an in-flight trip write without locking its live bus first', async () => {
    const { admin, driver1: driver } = north;
    const assigned = await call('POST', '/api/admin/assignments', {
      body: { driverId: driver.id, busId: north.busId2, routeId: driver.routeId }, session: admin
    });
    expect(assigned.status).toBe(201);
    const started = await call('POST', '/api/driver/trips', { body: {}, session: driver.session });
    expect(started.status).toBe(201);

    const writer = await db.connect();
    let revocation: ReturnType<typeof call> | undefined;
    try {
      await writer.query('BEGIN');
      const pid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await writer.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [started.body.trip.id]);
      revocation = call('PATCH', `/api/admin/assignments/${assigned.body.assignmentId}`, {
        body: { active: false }, session: admin
      });
      await expect.poll(async () => (await sql<{ waiting: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting', [pid]
      ))[0]?.waiting, { timeout: 2000 }).toBe(true);
      // An in-flight GPS write already owns the trip and must still be able to lock its bus.
      await writer.query('SELECT bus_id FROM bus_live WHERE bus_id = $1 FOR UPDATE NOWAIT', [north.busId2]);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
      if (revocation) expect((await revocation).status).toBe(200);
    }
    const live = await sql<{ trip_active: boolean }>('SELECT trip_active FROM bus_live WHERE bus_id = $1', [north.busId2]);
    expect(live[0]?.trip_active).toBe(false);
  });

  it('replaces an idle assignment atomically and rejects changes during its trip', async () => {
    const { admin, driver1, driver2, otherRouteId } = south;
    const [current] = await sql<{ id: number }>('SELECT id FROM assignments WHERE driver_id = $1 AND active', [driver2.id]);
    const replacement = {
      driverId: driver1.id, busId: driver1.busId, routeId: otherRouteId, replacesAssignmentId: current!.id
    };
    const start = await call('POST', '/api/driver/trips', { body: {}, session: driver2.session });
    expect(start.status).toBe(201);
    const running = await call('POST', '/api/admin/assignments', { body: replacement, session: admin });
    expect(running.body.error.code).toBe('TRIP_ACTIVE');
    expect(await sql('SELECT id FROM assignments WHERE id = $1 AND active', [current!.id])).toHaveLength(1);
    await call('POST', `/api/driver/trips/${start.body.trip.id}/end`, { body: {}, session: driver2.session });

    const foreign = await call('POST', '/api/admin/assignments', {
      body: { ...replacement, routeId: north.driver1.routeId }, session: admin
    });
    expect(foreign.status).toBe(404);
    expect(await sql('SELECT id FROM assignments WHERE id = $1 AND active', [current!.id])).toHaveLength(1);

    const oldSocket = await connectSocket(await ticketFor(driver2.session));
    const newSocket = await connectSocket(await ticketFor(driver1.session));
    try {
      expect((await ack(oldSocket, 'route:subscribe', { routeId: driver1.routeId })).ok).toBe(true);
      const release = new Promise((resolve) => oldSocket.once('assignment:released', resolve));
      const assigned = new Promise((resolve) => newSocket.once('assignment:assigned', resolve));
      const replaced = await call('POST', '/api/admin/assignments', { body: replacement, session: admin });
      expect(replaced.status).toBe(201);
      expect(await release).toEqual({ routeId: driver1.routeId });
      expect(await assigned).toEqual({ busId: driver1.busId, routeId: otherRouteId });
      expect(await sql('SELECT id FROM assignments WHERE bus_id = $1 AND active', [driver1.busId]))
        .toEqual([{ id: replaced.body.assignmentId }]);
      expect(await sql('SELECT route_id, trip_active FROM bus_live WHERE bus_id = $1', [driver1.busId]))
        .toEqual([{ route_id: otherRouteId, trip_active: false }]);
    } finally {
      oldSocket.close();
      newSocket.close();
    }
  });
});
