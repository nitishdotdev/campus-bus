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
 * Persistent driver assignment notifications, administrator assignment validation and concurrency,
 * and college isolation for both. Each test ends the assignments it creates, so tests stay independent.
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
  collegeId: number;
  admin: Session;
  d1: { id: number; session: Session };
  d2: { id: number; session: Session };
  bus1: number;
  bus2: number;
  route1: number;
  route2: number;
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
  const route = async (code: string) => {
    const id = (await sql<{ id: number }>('INSERT INTO routes (code, name, college_id) VALUES ($1, $2, $3) RETURNING id', [code, `${tag} ${code} route`, collegeId]))[0]!.id;
    await sql('INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, 0, $2, 28.60, 77.40), ($1, 1, $3, 28.61, 77.41)',
      [id, `${tag} first stop`, `${tag} last stop`]);
    return id;
  };
  const bus1 = await bus(`${tag.toUpperCase()}-1`);
  const bus2 = await bus(`${tag.toUpperCase()}-2`);
  const route1 = await route(`${tag.toUpperCase()}-R1`);
  const route2 = await route(`${tag.toUpperCase()}-R2`);
  return {
    collegeId: collegeId!,
    admin: await login(`${tag}-admin@x.test`, 'admin'),
    d1: { id: d1, session: await login(`${tag}-d1@x.test`, 'driver') },
    d2: { id: d2, session: await login(`${tag}-d2@x.test`, 'driver') },
    bus1, bus2, route1, route2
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

const assign = (c: College, driverId: number, busId: number, routeId: number) =>
  call('POST', '/api/admin/assignments', { body: { driverId, busId, routeId }, session: c.admin });

const endAssignment = (c: College, assignmentId: number) =>
  call('PATCH', `/api/admin/assignments/${assignmentId}`, { body: { active: false }, session: c.admin });

const inbox = (session: Session) => call('GET', '/api/driver/notifications', { session });

async function notificationRows(driverId: number) {
  return sql<{ kind: string; assignment_id: number }>(
    'SELECT kind, assignment_id FROM driver_notifications WHERE driver_id = $1 ORDER BY id', [driverId]
  );
}

describe('assignment notifications', () => {
  it('an assignment persists an unread notification with bus, route and stops, readable after the driver was offline', async () => {
    const created = await assign(south, south.d1.id, south.bus1, south.route1);
    expect(created.status).toBe(201);
    // No socket is connected: the driver is offline. The notification must still be there at next sign-in.
    const fresh = await login(`south-d1@x.test`, 'driver');
    const list = await inbox(fresh);
    expect(list.status).toBe(200);
    expect(list.body.unreadCount).toBe(1);
    const [item] = list.body.items;
    expect(item).toMatchObject({
      kind: 'assigned',
      busCode: 'SOUTH-1',
      routeName: 'south SOUTH-R1 route',
      firstStop: 'south first stop',
      lastStop: 'south last stop',
      assignmentId: created.body.assignmentId,
      assignmentActive: true,
      readAt: null
    });
    expect(typeof item.createdAt).toBe('string');
    await endAssignment(south, created.body.assignmentId);
  });

  it('a repeated read keeps the first read time and lowers the unread count by one', async () => {
    const list = await inbox(south.d1.session);
    const item = list.body.items.find((i: any) => i.readAt === null);
    expect(item).toBeTruthy();
    const unreadBefore = list.body.unreadCount;
    expect((await call('POST', `/api/driver/notifications/${item.id}/read`, { session: south.d1.session, body: {} })).status).toBe(200);
    const once = await inbox(south.d1.session);
    const readAt = once.body.items.find((i: any) => i.id === item.id).readAt;
    expect(readAt).toBeTruthy();
    expect(once.body.unreadCount).toBe(unreadBefore - 1);
    await call('POST', `/api/driver/notifications/${item.id}/read`, { session: south.d1.session, body: {} });
    const again = await inbox(south.d1.session);
    expect(again.body.items.find((i: any) => i.id === item.id).readAt).toBe(readAt);
    expect(again.body.unreadCount).toBe(unreadBefore - 1);
  });

  it('a driver cannot read or change another driver\'s notification', async () => {
    const id = (await inbox(south.d1.session)).body.items[0].id;
    const other = await call('POST', `/api/driver/notifications/${id}/read`, { session: south.d2.session, body: {} });
    expect(other.status).toBe(404);
    expect((await inbox(south.d2.session)).body.items).toEqual([]);
  });

  it('a live driver is told in real time, and the notification is not duplicated by a repeated request', async () => {
    const socket = await connectSocket(await ticketFor(south.d2.session));
    const events: string[] = [];
    socket.on('assignment:assigned', () => events.push('assigned'));
    const created = await assign(south, south.d2.id, south.bus2, south.route1);
    expect(created.status).toBe(201);
    await wait(300);
    expect(events).toEqual(['assigned']);
    // Duplicate request for the same driver is refused, and it adds no notification row.
    const repeat = await assign(south, south.d2.id, south.bus2, south.route1);
    expect(repeat.status).toBe(409);
    expect(await notificationRows(south.d2.id)).toHaveLength(1);
    socket.close();
    await endAssignment(south, created.body.assignmentId);
  });

  it('cancelling an assignment records a revocation and marks it no longer active', async () => {
    const created = await assign(south, south.d1.id, south.bus1, south.route1);
    const ended = await endAssignment(south, created.body.assignmentId);
    expect(ended.status).toBe(200);
    const list = await inbox(south.d1.session);
    const revoked = list.body.items.find((i: any) => i.kind === 'revoked');
    expect(revoked).toMatchObject({ assignmentId: created.body.assignmentId, assignmentActive: false });
    // Ending twice must not create a second revocation row.
    await endAssignment(south, created.body.assignmentId);
    const revokedForThis = (await notificationRows(south.d1.id)).filter((r) => r.kind === 'revoked' && r.assignment_id === created.body.assignmentId);
    expect(revokedForThis).toHaveLength(1);
  });

  it('a bus disabled during an assignment records a revocation for its driver', async () => {
    const created = await assign(south, south.d1.id, south.bus1, south.route1);
    const disabled = await call('PATCH', `/api/admin/buses/${south.bus1}`, { body: { status: 'disabled' }, session: south.admin });
    expect(disabled.status).toBe(200);
    const rows = await notificationRows(south.d1.id);
    expect(rows.some((r) => r.kind === 'revoked' && r.assignment_id === created.body.assignmentId)).toBe(true);
    await call('PATCH', `/api/admin/buses/${south.bus1}`, { body: { status: 'active' }, session: south.admin });
  });

  it('concurrent requests cannot give one driver two buses, or one bus two drivers', async () => {
    const [a, b] = await Promise.all([
      assign(south, south.d1.id, south.bus1, south.route1),
      assign(south, south.d1.id, south.bus2, south.route1)
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const winner = a.status === 201 ? a : b;
    expect((await sql("SELECT 1 FROM assignments WHERE driver_id = $1 AND active", [south.d1.id]))).toHaveLength(1);
    await endAssignment(south, winner.body.assignmentId);

    const [c, d] = await Promise.all([
      assign(south, south.d1.id, south.bus1, south.route1),
      assign(south, south.d2.id, south.bus1, south.route1)
    ]);
    expect([c.status, d.status].sort()).toEqual([201, 409]);
    const owner = c.status === 201 ? c : d;
    await endAssignment(south, owner.body.assignmentId);
  });

  it('a college cannot assign another college\'s driver, bus or route, and writes no notification', async () => {
    const before = await sql<{ n: number }>('SELECT count(*)::int AS n FROM driver_notifications');
    const crossDriver = await assign(north, south.d1.id, north.bus1, north.route1);
    expect([404, 422, 409]).toContain(crossDriver.status);
    const crossBus = await assign(south, south.d1.id, north.bus1, south.route1);
    expect([404, 422, 409]).toContain(crossBus.status);
    const crossRoute = await assign(south, south.d1.id, south.bus1, north.route1);
    expect([404, 422, 409]).toContain(crossRoute.status);
    const after = await sql<{ n: number }>('SELECT count(*)::int AS n FROM driver_notifications');
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('a college\'s notifications are never listed for another college\'s driver', async () => {
    const created = await assign(north, north.d1.id, north.bus1, north.route1);
    expect(created.status).toBe(201);
    const southList = await inbox(south.d1.session);
    expect(southList.body.items.every((i: any) => i.busCode.startsWith('SOUTH'))).toBe(true);
    const northList = await inbox(north.d1.session);
    expect(northList.body.items.map((i: any) => i.busCode)).toEqual(['NORTH-1']);
    await endAssignment(north, created.body.assignmentId);
  });

  it('mark-all-read affects only the caller', async () => {
    const created = await assign(north, north.d2.id, north.bus2, north.route2);
    const southBefore = (await inbox(south.d2.session)).body.unreadCount;
    expect((await call('POST', '/api/driver/notifications/read-all', { session: north.d2.session, body: {} })).status).toBe(200);
    expect((await inbox(north.d2.session)).body.unreadCount).toBe(0);
    expect((await inbox(south.d2.session)).body.unreadCount).toBe(southBefore);
    await endAssignment(north, created.body.assignmentId);
  });
});


describe('explicit driver assignment acknowledgement', () => {
  it('is distinct from reading, concurrent/idempotent, visible to the admin and retained on the original assignment', async () => {
    const created = await assign(south, south.d1.id, south.bus1, south.route1);
    expect(created.status).toBe(201);
    const id = created.body.assignmentId as number;
    const accept = () => call('POST', `/api/driver/assignments/${id}/acknowledge`, { session: south.d1.session, body: {} });
    const driverView = () => call('GET', '/api/driver/assignment', { session: south.d1.session });
    const adminView = async () => (await call('GET', '/api/admin/assignments', { session: south.admin }))
      .body.items.find((item: { id: number }) => item.id === id);
    try {
      expect((await call('POST', '/api/driver/notifications/read-all', { session: south.d1.session, body: {} })).status).toBe(200);
      expect((await driverView()).body.assignment).toMatchObject({ id, acknowledgedAt: null });
      expect(await adminView()).toMatchObject({ id, acknowledgedAt: null });
      const [first, second] = await Promise.all([accept(), accept()]);
      expect([first.status, second.status]).toEqual([200, 200]);
      const at = first.body.acknowledgedAt;
      expect(new Date(at).toISOString()).toBe(at);
      expect(second.body.acknowledgedAt).toBe(at);
      expect((await driverView()).body.assignment.acknowledgedAt).toBe(at);
      expect(await adminView()).toMatchObject({ active: true, acknowledgedAt: at });
      expect(await sql('SELECT actor_id FROM audit_events WHERE action = $1 AND entity_id = $2', ['assignment.acknowledged', String(id)]))
        .toEqual([{ actor_id: south.d1.id }]);
      await endAssignment(south, id);
      expect((await driverView()).body.assignment).toBeNull();
      expect(await adminView()).toMatchObject({ active: false, acknowledgedAt: at });
      const next = await assign(south, south.d1.id, south.bus1, south.route1);
      expect(next.status).toBe(201);
      try {
        // A delayed retry posted for the old assignment must never accept its replacement.
        expect((await accept()).status).toBe(404);
        expect((await driverView()).body.assignment).toMatchObject({ id: next.body.assignmentId, acknowledgedAt: null });
      } finally { await endAssignment(south, next.body.assignmentId); }
    } finally { await endAssignment(south, id); }
  });
});
