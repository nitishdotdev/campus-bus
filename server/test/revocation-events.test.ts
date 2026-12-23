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
import { revokeAllUserSessions } from '../src/lib/sessions.js';

/**
 * Session revocation must reach live sockets immediately, including revocations made outside the
 * server process (the recovery CLI) and on other instances. A periodic sweep is only a fallback.
 * Chat is used as the probe because it is the protected event stream most sensitive to a delay.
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
interface Trip { tripId: number; student1: { id: number; session: Session }; student2: { id: number; session: Session } }
interface College { name: string; trip: Trip }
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
  const driver = await user(`${tag}-driver@x.test`, `Driver ${tag}`, 'driver');
  const s1 = await user(`${tag}-s1@x.test`, `Student one ${tag}`, 'student');
  const s2 = await user(`${tag}-s2@x.test`, `Student two ${tag}`, 'student');
  const busId = (await sql<{ id: number }>('INSERT INTO buses (code, capacity, college_id) VALUES ($1, 30, $2) RETURNING id', [`${tag.toUpperCase()}-BUS`, collegeId]))[0]!.id;
  await sql('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [busId, collegeId]);
  const routeId = (await sql<{ id: number }>('INSERT INTO routes (code, name, college_id) VALUES ($1, $1, $2) RETURNING id', [`${tag.toUpperCase()}-R`, collegeId]))[0]!.id;
  const assignmentId = (await sql<{ id: number }>(
    'INSERT INTO assignments (driver_id, bus_id, route_id, active, college_id) VALUES ($1, $2, $3, true, $4) RETURNING id',
    [driver, busId, routeId, collegeId]
  ))[0]!.id;
  const tripId = (await sql<{ id: number }>(
    `INSERT INTO trips (bus_id, route_id, driver_id, assignment_id, status, source, started_at, college_id)
     VALUES ($1, $2, $3, $4, 'active', 'production', now(), $5) RETURNING id`,
    [busId, routeId, driver, assignmentId, collegeId]
  ))[0]!.id;
  await sql('UPDATE bus_live SET trip_id = $2, route_id = $3, trip_active = true WHERE bus_id = $1', [busId, tripId, routeId]);
  await sql('INSERT INTO chat_members (trip_id, user_id, college_id) VALUES ($1, $2, $3), ($1, $4, $3)', [tripId, s1, collegeId, s2]);
  return {
    name: tag,
    trip: {
      tripId,
      student1: { id: s1, session: await login(`${tag}-s1@x.test`, 'student') },
      student2: { id: s2, session: await login(`${tag}-s2@x.test`, 'student') }
    }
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

describe('session revocation reaches live chat sockets immediately', () => {
  it('a student whose sessions are revoked outside the server loses the socket and chat delivery', async () => {
    const { trip } = south;
    const revoked = await connectSocket(await ticketFor(trip.student1.session));
    expect((await ack(revoked, 'chat:subscribe', { tripId: trip.tripId })).ok).toBe(true);
    const received: unknown[] = [];
    revoked.on('chat:changed', (tripId: unknown) => received.push(tripId));

    // Revocation performed by a path that does not call the live hub (for example the recovery CLI).
    await revokeAllUserSessions(db, trip.student1.id);
    await wait(1000);
    expect(revoked.connected).toBe(false);

    // Activity after revocation must not reach the revoked socket.
    const posted = await call('POST', `/api/chat/${trip.tripId}/messages`, { session: trip.student2.session, body: { message: 'after revocation' } });
    expect(posted.status).toBe(201);
    await wait(500);
    expect(received).toEqual([]);

    // The revoked student cannot reconnect or read history.
    const history = await call('GET', `/api/chat/${trip.tripId}/messages`, { session: trip.student1.session });
    expect(history.status).toBe(401);
    const retry = await call('POST', '/api/auth/socket-ticket', { session: trip.student1.session, body: {} });
    expect(retry.status).toBe(401);
  });

  it('the other college keeps its live chat session and events', async () => {
    const { trip } = north;
    const other = await connectSocket(await ticketFor(trip.student2.session));
    expect((await ack(other, 'chat:subscribe', { tripId: trip.tripId })).ok).toBe(true);
    const received: unknown[] = [];
    other.on('chat:changed', (tripId: unknown) => received.push(tripId));

    // Revoke a student in the other college; this college must be unaffected.
    await revokeAllUserSessions(db, south.trip.student2.id);
    await call('POST', `/api/chat/${trip.tripId}/messages`, { session: trip.student1.session, body: { message: 'north is unaffected' } });
    await wait(500);
    expect(other.connected).toBe(true);
    expect(received).toEqual([trip.tripId]);
    other.close();
  });

  it('a student cannot subscribe to another college\'s trip chat', async () => {
    const socket = await connectSocket(await ticketFor(north.trip.student1.session));
    const result = await ack(socket, 'chat:subscribe', { tripId: south.trip.tripId });
    expect(result.ok).toBe(false);
    socket.close();
  });

  it('manipulated trip identifiers across colleges return the same response as a missing trip', async () => {
    const foreign = north.trip.student1.session;
    const crossRead = await call('GET', `/api/chat/${south.trip.tripId}/messages`, { session: foreign });
    const missingRead = await call('GET', '/api/chat/987654321/messages', { session: foreign });
    expect(crossRead.status).toBe(missingRead.status);
    expect(crossRead.body).toEqual(missingRead.body);

    const crossPost = await call('POST', `/api/chat/${south.trip.tripId}/messages`, { session: foreign, body: { message: 'probe' } });
    const missingPost = await call('POST', '/api/chat/987654321/messages', { session: foreign, body: { message: 'probe' } });
    expect(crossPost.status).toBe(missingPost.status);
    expect(crossPost.body).toEqual(missingPost.body);
  });
});
