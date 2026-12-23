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
 * Live route synchronization after assignment changes.
 *
 * A bus's live route is the route of its current assignment. When that assignment changes, the old
 * route's subscribers must receive a scoped removal, the new route's subscribers must receive the new
 * state, and an active trip must not keep accepting GPS from a revoked assignment. Permanent records
 * (routes, buses, trips, telemetry) must survive every change.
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
interface Person { id: number; session: Session }
interface College {
  collegeId: number;
  admin: Session;
  driver1: Person;
  driver2: Person;
  student: Person;
  bus1: number;
  bus2: number;
  routeA: number;
  routeB: number;
}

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

function connectSocket(ticket: string, perMessageDeflate = true): Promise<Socket> {
  const socket = ioClient(base, {
    path: '/socket.io', auth: { ticket }, extraHeaders: { origin: ORIGIN }, reconnection: false, transports: ['websocket'], perMessageDeflate
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => { socket.close(); reject(err); });
  });
}

/** Records every event a socket receives, so tests can assert on what did and did not arrive. */
function record(socket: Socket): { event: string; payload: any }[] {
  const events: { event: string; payload: any }[] = [];
  for (const event of ['bus:update', 'bus:removed', 'fleet:invalidated', 'assignment:released', 'assignment:assigned']) {
    socket.on(event, (payload: any) => events.push({ event, payload }));
  }
  return events;
}

const ack = (socket: Socket, event: string, payload: unknown) =>
  new Promise<any>((resolve) => socket.emit(event, payload, resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(text, params)).rows as T[];
}

async function buildCollege(tag: string, slug: string, name: string): Promise<College> {
  const collegeId = (await sql<{ id: number }>('INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING id', [slug, name]))[0]!.id;
  const hash = await hashPassword(PASSWORD);
  const user = async (email: string, fullName: string, role: Role) =>
    (await sql<{ id: number }>(
      'INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [email, fullName, role, hash, collegeId]
    ))[0]!.id;
  await user(`${tag}-admin@x.test`, `Admin ${tag}`, 'admin');
  const d1 = await user(`${tag}-d1@x.test`, `Driver one ${tag}`, 'driver');
  const d2 = await user(`${tag}-d2@x.test`, `Driver two ${tag}`, 'driver');
  await user(`${tag}-s@x.test`, `Student ${tag}`, 'student');
  const bus = async (code: string) => {
    const id = (await sql<{ id: number }>('INSERT INTO buses (code, capacity, college_id) VALUES ($1, 30, $2) RETURNING id', [code, collegeId]))[0]!.id;
    await sql('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [id, collegeId]);
    return id;
  };
  const route = async (code: string) =>
    (await sql<{ id: number }>('INSERT INTO routes (code, name, college_id) VALUES ($1, $1, $2) RETURNING id', [code, collegeId]))[0]!.id;
  const bus1 = await bus(`${tag.toUpperCase()}-1`);
  const bus2 = await bus(`${tag.toUpperCase()}-2`);
  const routeA = await route(`${tag.toUpperCase()}-A`);
  const routeB = await route(`${tag.toUpperCase()}-B`);
  return {
    collegeId,
    admin: await login(`${tag}-admin@x.test`, 'admin'),
    driver1: { id: d1, session: await login(`${tag}-d1@x.test`, 'driver') },
    driver2: { id: d2, session: await login(`${tag}-d2@x.test`, 'driver') },
    student: { id: 0, session: await login(`${tag}-s@x.test`, 'student') },
    bus1, bus2, routeA, routeB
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
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

const POS = { lat: 28.6752, lng: 77.4538, accuracyM: 5 };
const telemetry = (session: Session, tripId: number, seq: number, ageMs = 1000) =>
  call('POST', `/api/driver/trips/${tripId}/telemetry`, {
    session,
    body: { seq, ...POS, recordedAt: new Date(Date.now() - ageMs).toISOString() }
  });

describe('live route synchronization after assignment changes', () => {
  let south: College;
  let north: College;
  let studentA: Socket;
  let studentB: Socket;
  let uncompressedStudentA: Socket;
  let studentAEvents: { event: string; payload: any }[];
  let studentBEvents: { event: string; payload: any }[];
  let otherCollegeEvents: { event: string; payload: any }[];
  let assignmentId: number;
  let tripId: number;

  const busRemovedFor = (events: { event: string; payload: any }[], busId: number) =>
    events.filter((e) => e.event === 'bus:removed' && e.payload.busId === busId);
  const busUpdatesFor = (events: { event: string; payload: any }[], busId: number, routeId?: number) =>
    events.filter((e) => e.event === 'bus:update' && e.payload.busId === busId && (routeId === undefined || e.payload.routeId === routeId));

  beforeAll(async () => {
    south = await buildCollege('south', 'sync-south', 'Sync south');
    north = await buildCollege('north', 'sync-north', 'Sync north');
    // Both students of the south college watch different routes; the north student watches nothing in south.
    studentA = await connectSocket(await ticketFor(south.student.session));
    studentB = await connectSocket(await ticketFor(south.student.session));
    uncompressedStudentA = await connectSocket(await ticketFor(south.student.session), false);
    const otherStudent = await connectSocket(await ticketFor(north.student.session));
    studentAEvents = record(studentA);
    studentBEvents = record(studentB);
    otherCollegeEvents = record(otherStudent);
    expect((await ack(studentA, 'route:subscribe', { routeId: south.routeA })).ok).toBe(true);
    expect((await ack(uncompressedStudentA, 'route:subscribe', { routeId: south.routeA })).ok).toBe(true);
    expect((await ack(studentB, 'route:subscribe', { routeId: south.routeB })).ok).toBe(true);
    expect((await ack(otherStudent, 'route:subscribe', { routeId: north.routeA })).ok).toBe(true);
  });

  afterAll(() => {
    for (const s of [studentA, studentB, uncompressedStudentA]) s?.close();
  });

  it('assigning a bus to Route A publishes it to Route A subscribers only, and invalidates students', async () => {
    const res = await call('POST', '/api/admin/assignments', {
      body: { driverId: south.driver1.id, busId: south.bus1, routeId: south.routeA }, session: south.admin
    });
    expect(res.status).toBe(201);
    assignmentId = res.body.assignmentId;
    await wait(300);
    const onA = busUpdatesFor(studentAEvents, south.bus1, south.routeA);
    expect(onA.length).toBeGreaterThan(0);
    expect(onA.at(-1)!.payload.routeId).toBe(south.routeA);
    expect(busUpdatesFor(studentBEvents, south.bus1)).toEqual([]);
    expect(studentAEvents.some((e) => e.event === 'fleet:invalidated')).toBe(true);
    expect(studentBEvents.some((e) => e.event === 'fleet:invalidated')).toBe(true);
    expect(otherCollegeEvents).toEqual([]);
  });

  it('a live trip on Route A shares GPS that reaches Route A subscribers', async () => {
    const started = await call('POST', '/api/driver/trips', { body: {}, session: south.driver1.session });
    expect(started.status).toBe(201);
    tripId = started.body.trip.id;
    const from = (socket: Socket) => {
      const transport = socket.io.engine.transport as unknown as { ws: { extensions: string } };
      return transport.ws.extensions;
    };
    expect(from(studentA)).toBe('permessage-deflate');
    expect(from(uncompressedStudentA)).toBe('');
    const uncompressedEvents = record(uncompressedStudentA);
    const sent = await telemetry(south.driver1.session, tripId, 1);
    expect(sent.body.accepted).toBe(true);
    await wait(300);
    const latest = busUpdatesFor(studentAEvents, south.bus1, south.routeA).at(-1)!;
    expect(latest.payload.tripActive).toBe(true);
    expect(latest.payload.position).toBeTruthy();
    expect(busUpdatesFor(uncompressedEvents, south.bus1, south.routeA).at(-1)?.payload).toEqual(latest.payload);
  });

  it('revoking the assignment ends the active trip, removes the bus from Route A and rejects later GPS', async () => {
    const mark = studentAEvents.length;
    const revoked = await call('PATCH', `/api/admin/assignments/${assignmentId}`, { body: { active: false }, session: south.admin });
    expect(revoked.status).toBe(200);
    await wait(300);

    const removal = busRemovedFor(studentAEvents.slice(mark), south.bus1);
    expect(removal.at(-1)?.payload).toMatchObject({ busId: south.bus1, routeId: south.routeA });
    expect(studentBEvents.some((e) => e.event === 'bus:removed')).toBe(false);

    const [live] = await sql<{ route_id: number | null; trip_active: boolean; lat: number | null }>(
      'SELECT route_id, trip_active, lat FROM bus_live WHERE bus_id = $1', [south.bus1]
    );
    expect(live).toMatchObject({ route_id: null, trip_active: false, lat: null });

    const [trip] = await sql<{ status: string }>('SELECT status FROM trips WHERE id = $1', [tripId]);
    expect(trip?.status).toBe('ended');

    const rejected = await telemetry(south.driver1.session, tripId, 2);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('TRIP_NOT_ACTIVE');

    const snapshot = await call('GET', `/api/routes/${south.routeA}/live`, { session: south.student.session });
    expect(snapshot.body.buses.some((b: any) => b.busId === south.bus1)).toBe(false);

    // Historical records survive: the assignment row, the trip and its telemetry samples.
    const [asg] = await sql<{ active: boolean }>('SELECT active FROM assignments WHERE id = $1', [assignmentId]);
    expect(asg?.active).toBe(false);
    const [samples] = await sql<{ n: number }>('SELECT count(*)::int AS n FROM telemetry_samples WHERE trip_id = $1', [tripId]);
    expect(samples?.n).toBeGreaterThan(0);
  });

  it('reassigning the bus to Route B appears on Route B only, and Route B subscribers receive the new state', async () => {
    const mark = studentBEvents.length;
    const res = await call('POST', '/api/admin/assignments', {
      body: { driverId: south.driver2.id, busId: south.bus1, routeId: south.routeB }, session: south.admin
    });
    expect(res.status).toBe(201);
    await wait(300);
    const onB = busUpdatesFor(studentBEvents.slice(mark), south.bus1, south.routeB);
    expect(onB.length).toBeGreaterThan(0);
    expect(onB.at(-1)!.payload.driverName).toBeTruthy();
    expect(busUpdatesFor(studentAEvents, south.bus1, south.routeB)).toEqual([]);
  });

  it('a normal trip completion keeps the assignment valid and the bus can start another trip', async () => {
    const started = await call('POST', '/api/driver/trips', { body: {}, session: south.driver2.session });
    expect(started.status).toBe(201);
    const ended = await call('POST', `/api/driver/trips/${started.body.trip.id}/end`, { body: {}, session: south.driver2.session });
    expect(ended.status).toBe(200);

    const [asg] = await sql<{ active: boolean }>(
      'SELECT active FROM assignments WHERE bus_id = $1 AND driver_id = $2', [south.bus1, south.driver2.id]
    );
    expect(asg?.active).toBe(true);
    const [live] = await sql<{ route_id: number | null; trip_active: boolean }>(
      'SELECT route_id, trip_active FROM bus_live WHERE bus_id = $1', [south.bus1]
    );
    expect(live).toMatchObject({ route_id: south.routeB, trip_active: false });

    const again = await call('POST', '/api/driver/trips', { body: {}, session: south.driver2.session });
    expect(again.status).toBe(201);
    await call('POST', `/api/driver/trips/${again.body.trip.id}/end`, { body: {}, session: south.driver2.session });
  });

  it('disabling a bus removes it from its route and ends its assignment', async () => {
    const mark = studentBEvents.length;
    const res = await call('PATCH', `/api/admin/buses/${south.bus1}`, { body: { status: 'disabled' }, session: south.admin });
    expect(res.status).toBe(200);
    await wait(300);
    expect(busRemovedFor(studentBEvents.slice(mark), south.bus1).at(-1)?.payload).toMatchObject({ routeId: south.routeB });
    const [live] = await sql<{ route_id: number | null }>('SELECT route_id FROM bus_live WHERE bus_id = $1', [south.bus1]);
    expect(live?.route_id).toBeNull();
    const [asg] = await sql<{ active: boolean }>('SELECT active FROM assignments WHERE bus_id = $1 AND driver_id = $2 ORDER BY id DESC LIMIT 1', [south.bus1, south.driver2.id]);
    expect(asg?.active).toBe(false);
    await call('PATCH', `/api/admin/buses/${south.bus1}`, { body: { status: 'active' }, session: south.admin });
  });

  it('disabling a driver removes the bus from the route they were assigned to', async () => {
    const assigned = await call('POST', '/api/admin/assignments', {
      body: { driverId: south.driver1.id, busId: south.bus2, routeId: south.routeA }, session: south.admin
    });
    expect(assigned.status).toBe(201);
    const mark = studentAEvents.length;
    const res = await call('PATCH', `/api/admin/users/${south.driver1.id}`, { body: { status: 'disabled' }, session: south.admin });
    expect(res.status).toBe(200);
    await wait(300);
    expect(busRemovedFor(studentAEvents.slice(mark), south.bus2).at(-1)?.payload).toMatchObject({ routeId: south.routeA });
    const [live] = await sql<{ route_id: number | null }>('SELECT route_id FROM bus_live WHERE bus_id = $1', [south.bus2]);
    expect(live?.route_id).toBeNull();
    await call('PATCH', `/api/admin/users/${south.driver1.id}`, { body: { status: 'active' }, session: south.admin });
  });

  it('disabling a route removes its buses from the route subscribers', async () => {
    const assigned = await call('POST', '/api/admin/assignments', {
      body: { driverId: south.driver2.id, busId: south.bus2, routeId: south.routeB }, session: south.admin
    });
    expect(assigned.status).toBe(201);
    const mark = studentBEvents.length;
    const res = await call('PATCH', `/api/admin/routes/${south.routeB}`, { body: { status: 'disabled' }, session: south.admin });
    expect(res.status).toBe(200);
    await wait(300);
    expect(busRemovedFor(studentBEvents.slice(mark), south.bus2).at(-1)?.payload).toMatchObject({ routeId: south.routeB });
    const [live] = await sql<{ route_id: number | null }>('SELECT route_id FROM bus_live WHERE bus_id = $1', [south.bus2]);
    expect(live?.route_id).toBeNull();
    await call('PATCH', `/api/admin/routes/${south.routeB}`, { body: { status: 'active' }, session: south.admin });
  });

  it('a reconnecting student gets a snapshot without buses that left the route', async () => {
    const fresh = await connectSocket(await ticketFor(south.student.session));
    const snapshot = await ack(fresh, 'route:subscribe', { routeId: south.routeA });
    expect(snapshot.ok).toBe(true);
    expect(snapshot.buses.some((b: any) => b.busId === south.bus1)).toBe(false);
    fresh.close();
  });

  it('no event from this college reached the other college, and the other college keeps its own routes', async () => {
    expect(otherCollegeEvents).toEqual([]);
    expect(busRemovedFor(studentAEvents, north.bus1)).toEqual([]);
  });
});
