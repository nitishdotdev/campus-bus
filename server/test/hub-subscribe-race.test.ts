import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { randomBytes } from 'node:crypto';
import type { BusLive } from '@campusbus/shared';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';
import { createSession, sha256 } from '../src/lib/sessions.js';
import { issueSocketTicket } from '../src/lib/socketTickets.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { getBusLive } from '../src/services/live.js';
import { collegeDb } from '../src/db.js';

const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test');
url.pathname = '/campusbus_hub_race_test';
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const ORIGIN = 'http://localhost:5173';

describe('hub room subscribe/unsubscribe race', () => {
  let pool: pg.Pool;
  let server: Server;
  let hub: LiveHub;
  let base: string;
  let collegeId: number;
  let routeId: number;
  let busId: number;
  let studentId: number;
  let driverId: number;
  let slowNextSnapshot = false;
  let releaseSlowSnapshot: (() => void) | null = null;
  let slowSnapshotEntered: (() => void) | null = null;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('DROP DATABASE IF EXISTS campusbus_hub_race_test WITH (FORCE)');
      await admin.query('CREATE DATABASE campusbus_hub_race_test');
    } finally {
      await admin.end();
    }
    await migrate(url.toString(), false, () => undefined);
    pool = new pg.Pool({ connectionString: url.toString() });
    const hash = await hashPassword(randomBytes(12).toString('hex'));
    collegeId = Number((await pool.query('SELECT id FROM colleges ORDER BY id LIMIT 1')).rows[0].id);
    studentId = Number((await pool.query(
      "INSERT INTO users (college_id, email, full_name, role, password_hash) VALUES ($1, 'race-student@test.example', 'Race Student', 'student', $2) RETURNING id",
      [collegeId, hash]
    )).rows[0].id);
    driverId = Number((await pool.query(
      "INSERT INTO users (college_id, email, full_name, role, password_hash) VALUES ($1, 'race-driver@test.example', 'Race Driver', 'driver', $2) RETURNING id",
      [collegeId, hash]
    )).rows[0].id);
    busId = Number((await pool.query(
      "INSERT INTO buses (college_id, code, capacity) VALUES ($1, 'RC-01', 40) RETURNING id",
      [collegeId]
    )).rows[0].id);
    routeId = Number((await pool.query(
      "INSERT INTO routes (college_id, code, name) VALUES ($1, 'R-RACE', 'Race Route') RETURNING id",
      [collegeId]
    )).rows[0].id);
    await pool.query(
      "INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, 0, 'Stop A', 28.6692, 77.4538)",
      [routeId]
    );
    await pool.query(
      'INSERT INTO assignments (college_id, driver_id, bus_id, route_id, active) VALUES ($1, $2, $3, $4, true)',
      [collegeId, driverId, busId, routeId]
    );
    await pool.query(
      'INSERT INTO bus_live (college_id, bus_id, route_id, trip_active, version) VALUES ($1, $2, $3, true, 1)',
      [collegeId, busId, routeId]
    );

    const origConnect = pool.connect.bind(pool);
    const interceptingPool = Object.create(pool) as pg.Pool;
    interceptingPool.query = pool.query.bind(pool) as pg.Pool['query'];
    interceptingPool.connect = (async () => {
      const client = await origConnect();
      const origQuery = client.query.bind(client);
      const wrapped = new Proxy(client, {
        get(target, prop) {
          if (prop === 'query') {
            return async (text: string | pg.QueryConfig, values?: unknown[]) => {
              const sql = typeof text === 'string' ? text : text.text;
              if (slowNextSnapshot && sql.includes('live_bus_projection_cached_v2')) {
                slowNextSnapshot = false;
                const gate = new Promise<void>((resolve) => { releaseSlowSnapshot = resolve; });
                slowSnapshotEntered?.();
                await gate;
              }
              return (origQuery as any)(text, values);
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
      return wrapped;
    }) as pg.Pool['connect'];

    server = createServer();
    hub = attachRealtime(server, { db: interceptingPool, allowedOrigins: [ORIGIN] });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    base = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    releaseSlowSnapshot?.();
    await hub?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await pool?.end();
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('DROP DATABASE IF EXISTS campusbus_hub_race_test WITH (FORCE)');
    } finally {
      await admin.end();
    }
  });

  async function openStudentSocket(): Promise<Socket> {
    const sess = await createSession(pool, studentId, 60_000, 'college');
    const ticket = await issueSocketTicket(pool, sha256(sess.token), ORIGIN, 'college');
    if (!ticket) throw new Error('failed to issue ticket');
    const socket = ioClient(base, {
      path: '/socket.io', auth: { ticket }, extraHeaders: { origin: ORIGIN },
      reconnection: false, transports: ['websocket']
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (err) => { socket.close(); reject(err); });
    });
    return socket;
  }

  it('keeps socket in route room when a superseded subscribe finishes after unsubscribe + fast resubscribe', async () => {
    const socket = await openStudentSocket();
    try {
      const entered = new Promise<void>((resolve) => { slowSnapshotEntered = resolve; });
      slowNextSnapshot = true;

      // 1. First subscribe blocks inside the snapshot query after joining the room.
      const sub1 = new Promise<unknown>((resolve) => socket.emit('route:subscribe', { routeId }, resolve));
      await entered;

      // 2. Unsubscribe + second subscribe completes quickly and ACKs ok while sub1 is still blocked.
      socket.emit('route:unsubscribe', { routeId });
      const ack2 = await new Promise<{ ok: boolean }>((resolve) => socket.emit('route:subscribe', { routeId }, resolve));
      expect(ack2.ok).toBe(true);

      // 3. Release the slow first subscribe. It must NOT evict the active second subscription.
      releaseSlowSnapshot?.();
      releaseSlowSnapshot = null;
      await Promise.race([sub1, new Promise((resolve) => setTimeout(resolve, 150))]);

      // 4. Publishing a bus update must still reach this socket.
      const scoped = collegeDb(pool, collegeId);
      await pool.query('UPDATE bus_live SET version = 2 WHERE bus_id = $1', [busId]);
      const bus = await getBusLive(scoped, busId);
      expect(bus).not.toBeNull();
      const received = new Promise<BusLive>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('did not receive bus:update after resubscribe race')), 2000);
        socket.once('bus:update', (payload: BusLive) => { clearTimeout(timer); resolve(payload); });
      });
      hub.publishBus(bus!, collegeId, driverId);
      const got = await received;
      expect(got.busId).toBe(busId);
      expect(got.version).toBe(2);
    } finally {
      socket.close();
    }
  });

  it('removes socket from route room when unsubscribe occurs without a subsequent resubscribe', async () => {
    const socket = await openStudentSocket();
    try {
      const entered = new Promise<void>((resolve) => { slowSnapshotEntered = resolve; });
      slowNextSnapshot = true;

      const sub1 = new Promise<unknown>((resolve) => socket.emit('route:subscribe', { routeId }, resolve));
      await entered;
      socket.emit('route:unsubscribe', { routeId });
      releaseSlowSnapshot?.();
      releaseSlowSnapshot = null;
      await Promise.race([sub1, new Promise((resolve) => setTimeout(resolve, 150))]);

      const scoped = collegeDb(pool, collegeId);
      await pool.query('UPDATE bus_live SET version = 3 WHERE bus_id = $1', [busId]);
      const bus = await getBusLive(scoped, busId);
      expect(bus).not.toBeNull();
      let received = false;
      socket.once('bus:update', () => { received = true; });
      hub.publishBus(bus!, collegeId, driverId);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(received).toBe(false);
    } finally {
      socket.close();
    }
  });
});
