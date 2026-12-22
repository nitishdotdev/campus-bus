import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { isChatMember } from '../services/chat.js';
import type { BusLive, FreshnessThresholds } from '@campusbus/shared';
import pg from 'pg';
import { collegeDb, type Db } from '../db.js';
import { REVOCATION_CHANNEL, type SessionScope } from '../lib/sessions.js';
import { consumeSocketTicket, validPlatformSockets, validSocketTicket } from '../lib/socketTickets.js';
import { assignedRecipient, driverRouteSnapshot, routeSnapshot, studentRouteSnapshot, fleetRows, platformFleetSnapshot, toBusLive } from '../services/live.js';

export type OperationChange = 'announcements' | 'incidents' | 'transport';

export interface LiveHub {
  publishOperation(collegeId: number | number[], change: OperationChange): void;
  /**
   * Publishes a bus's state to the fleet and to its current route. When the bus was previously live on
   * another route, that route's subscribers receive a scoped removal (no data about the new route).
   */
  publishBus(bus: BusLive, collegeId: number, driverId?: number, previousRouteId?: number | null): void;
  /** Tells a college's students to refetch their fleet. Carries no data, so it can be sent to all students. */
  invalidateStudentFleet(collegeId: number): void;
  notifyUser(userId: number, event: string, payload: unknown): void;
  releaseDriverRoute(userId: number, routeId: number): void;
  publishChat(collegeId: number, tripId: number): void;
  disconnectUser(userId: number): void;
  disconnectSession(sessionHash: string): void;
  close(): Promise<void>;
}

interface SocketData {
  userId: number;
  collegeId: number;
  role: 'student' | 'driver' | 'admin';
  expiresAt: number;
  sessionHash: string;
  scope: SessionScope;
}

const PLATFORM_FLEET = 'platform:fleet';
const PLATFORM_OPERATIONS = 'platform:operations';
const chatRoom = (collegeId: number, tripId: number) => `college:${collegeId}:chat:${tripId}`;
const chatSchema = z.strictObject({ tripId: z.number().int().positive() });
const routeRoom = (collegeId: number, routeId: number, role: 'student' | 'admin') =>
  `college:${collegeId}:route:${routeId}:${role}`;
const routeIdSchema = z.strictObject({ routeId: z.number().int().positive() });
const driverRoom = (driverId: number, routeId: number) => `driver-route:${driverId}:${routeId}`;
type Ack = (response: { ok: true; buses: BusLive[]; serverTime: string } | { ok: false; error: { code: string; message: string } }) => void;

/**
 * Socket.IO fan-out. Clients exchange a one-time ticket for a connection bound to the REST session.
 * Route rooms are shared by students and admins. Drivers receive only their own bus.
 * user:<id> so that disabling an account can disconnect its sockets.
 */
/** A LISTEN connection and how to release it. */
export interface ListenerHandle {
  client: Pick<pg.ClientBase, 'on' | 'query' | 'removeAllListeners'>;
  close: () => void;
}

export function attachRealtime(
  httpServer: HttpServer,
  deps: {
    db: Db & Pick<pg.Pool, 'connect'>;
    allowedOrigins: string[];
    thresholds?: FreshnessThresholds;
    /** Opens the dedicated LISTEN connection. Defaults to a pooled connection. */
    listener?: () => Promise<ListenerHandle>;
  }
): LiveHub {
  const allowed = new Set(deps.allowedOrigins);
  const io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: false,
    cors: { origin: deps.allowedOrigins },
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      callback(null, origin !== undefined && allowed.has(origin));
    },
    // Keep the wire schema unchanged for mixed-version clients. Compress
    // substantial snapshots and GPS/ETA updates, not tiny control messages.
    // Each message gets its own dictionary and window; bound zlib work.
    perMessageDeflate: {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      serverMaxWindowBits: 12,
      concurrencyLimit: 4,
      threshold: 512,
      zlibDeflateOptions: { level: 1, memLevel: 4 },
    },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000
  });

  io.use(async (socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin !== undefined && !allowed.has(origin)) return next(new Error('FORBIDDEN_ORIGIN'));
    if (!origin) return next(new Error('FORBIDDEN_ORIGIN'));
    const ticket: unknown = socket.handshake.auth.ticket;
    if (!validSocketTicket(ticket)) return next(new Error('UNAUTHENTICATED'));
    try {
      const session = await consumeSocketTicket(deps.db, ticket, origin);
      if (!session) return next(new Error('UNAUTHENTICATED'));
      const data: SocketData = {
        userId: session.user_id, collegeId: session.college_id, role: session.role, sessionHash: session.token_hash, scope: session.scope, expiresAt: session.expires_at.getTime()
      };
      socket.data = data;
      next();
    } catch {
      next(new Error('LIVE_UNAVAILABLE'));
    }
  });

  // A driver may be released while either of the subscription reads is
  // awaiting PostgreSQL, before a room exists to remove the socket from.
  const pendingDriverJoins = new WeakMap<Socket, Map<string, symbol>>();
  io.on('connection', (socket: Socket) => {
    const me = socket.data as unknown as SocketData;
    // Discard an in-flight join when the user navigates away or sends a newer request.
    // Only keep entries for pending requests, never for every room a socket has visited.
    const joining = new Map<string, symbol>();
    if (me.scope === 'college' && me.role === 'driver') pendingDriverJoins.set(socket, joining);
    const leave = (room: string) => {
      joining.delete(room);
      void socket.leave(room);
    };
    // Per-socket token bucket stops authenticated subscription floods from exhausting the DB pool.
    let subTokens = 20;
    let lastRefill = Date.now();
    const allowSubscribe = () => {
      const now = Date.now();
      subTokens = Math.min(20, subTokens + ((now - lastRefill) / 1000) * 5);
      lastRefill = now;
      if (subTokens < 1) return false;
      subTokens -= 1;
      return true;
    };

    if (me.scope === 'platform') {
      void socket.join([`platform:user:${me.userId}`, `session:${me.sessionHash}`, 'platform:sessions']);
      const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, me.expiresAt - Date.now()));
      expiry.unref();
      socket.once('disconnect', () => clearTimeout(expiry));
      socket.on('platform:fleet:unsubscribe', () => leave(PLATFORM_FLEET));
      socket.on('platform:operations:unsubscribe', () => leave(PLATFORM_OPERATIONS));
      socket.on('platform:operations:subscribe', async (_payload: unknown, ack?: (result: { ok: boolean }) => void) => {
        if (typeof ack !== 'function') return;
        if (!allowSubscribe()) return ack({ ok: false });
        const request = Symbol();
        joining.set(PLATFORM_OPERATIONS, request);
        try {
          if (!(await authorizedPlatform([socket])).length || joining.get(PLATFORM_OPERATIONS) !== request) return;
          await socket.join(PLATFORM_OPERATIONS);
          if (joining.get(PLATFORM_OPERATIONS) !== request) { void socket.leave(PLATFORM_OPERATIONS); return; }
          ack({ ok: true });
        } finally {
          if (joining.get(PLATFORM_OPERATIONS) === request) joining.delete(PLATFORM_OPERATIONS);
        }
      });
      socket.on('platform:fleet:subscribe', async (_payload: unknown, ack?: Ack) => {
        if (typeof ack !== 'function') return;
        if (!allowSubscribe()) return ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many subscription requests.' } });
        const request = Symbol();
        joining.set(PLATFORM_FLEET, request);
        const current = () => socket.connected && joining.get(PLATFORM_FLEET) === request;
        try {
          if (!(await authorizedPlatform([socket])).length || !current()) return;
          await socket.join(PLATFORM_FLEET);
          if (!current()) { void socket.leave(PLATFORM_FLEET); return; }
          const snapshot = await platformFleetSnapshot(deps.db, deps.thresholds);
          if (!current()) { void socket.leave(PLATFORM_FLEET); return; }
          if ((await authorizedPlatform([socket])).length && current()) ack({ ok: true, ...snapshot });
        } catch {
          if (!current()) return;
          leave(PLATFORM_FLEET);
          ack({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live fleet is temporarily unavailable.' } });
        } finally {
          if (current()) joining.delete(PLATFORM_FLEET);
        }
      });
      return;
    }

    socket.on('platform:operations:subscribe', (_payload: unknown, ack?: (result: { ok: boolean }) => void) => {
      if (typeof ack === 'function') ack({ ok: false });
    });
    socket.on('platform:fleet:subscribe', (_payload: unknown, ack?: Ack) => {
      if (typeof ack === 'function') ack({ ok: false, error: { code: 'FORBIDDEN', message: 'Platform access is required.' } });
    });
    const db = collegeDb(deps.db, me.collegeId);
    socket.join([`user:${me.userId}`, `session:${me.sessionHash}`, `college-all:${me.collegeId}`]);
    // Students receive invalidation signals for the whole college fleet; see invalidateStudentFleet.
    if (me.role === 'admin') void socket.join(`college:${me.collegeId}:operators`);
    if (me.role === 'student') socket.join(`college:${me.collegeId}:students`);
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, me.expiresAt - Date.now()));
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));

    const roomFor = (routeId: number) => me.role === 'driver'
      ? driverRoom(me.userId, routeId)
      : routeRoom(me.collegeId, routeId, me.role);
    socket.on('route:subscribe', async (payload: unknown, ack?: Ack) => {
      if (typeof ack !== 'function') return;
      if (!allowSubscribe()) return ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many subscription requests.' } });
      const parsed = routeIdSchema.safeParse(payload);
      if (!parsed.success) return ack({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Invalid route.' } });
      const { routeId } = parsed.data;
      const room = roomFor(routeId);
      const request = Symbol();
      joining.set(room, request);
      const current = () => socket.connected && joining.get(room) === request;
      const denied = () => {
        leave(room);
        ack({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } });
      };
      try {
        // Authorize before joining. Then read a fresh snapshot inside the room so
        // a concurrent update is delivered even if it happens during the read.
        const { rows } = me.role === 'driver'
          ? await db.query(`SELECT 1 FROM assignments a JOIN routes r ON r.id = a.route_id
              WHERE a.driver_id = $1 AND a.active AND a.route_id = $2 AND r.status = 'active'`, [me.userId, routeId])
          : await db.query("SELECT 1 FROM routes WHERE id = $1 AND (status = 'active' OR $2::boolean)", [routeId, me.role === 'admin']);
        if (!current()) return;
        if (!rows.length) return denied();
        await socket.join(room);
        if (!current()) { void socket.leave(room); return; }
        const buses = me.role === 'driver'
          ? await driverRouteSnapshot(db, routeId, me.userId, deps.thresholds)
          : me.role === 'admin'
            ? await routeSnapshot(db, routeId, deps.thresholds)
            : await studentRouteSnapshot(db, routeId, deps.thresholds);
        if (!current()) { void socket.leave(room); return; }
        if (!buses) return denied();
        ack({ ok: true, buses, serverTime: new Date().toISOString() });
      } catch {
        if (!current()) return;
        leave(room);
        ack({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live route is temporarily unavailable.' } });
      } finally {
        if (current()) joining.delete(room);
      }
    });

    socket.on('route:unsubscribe', (payload: unknown) => {
      const parsed = routeIdSchema.safeParse(payload);
      if (parsed.success) leave(roomFor(parsed.data.routeId));
    });

    socket.on('chat:subscribe', async (payload: unknown, ack?: (result: { ok: boolean }) => void) => {
      if (typeof ack !== 'function') return;
      if (!allowSubscribe()) return ack({ ok: false });
      const parsed = chatSchema.safeParse(payload);
      if (!parsed.success || me.role !== 'student') return ack({ ok: false });
      const { tripId } = parsed.data;
      const room = chatRoom(me.collegeId, tripId);
      const request = Symbol();
      joining.set(room, request);
      try {
        const authorized = await isChatMember(db, tripId, me.userId);
        if (!socket.connected || joining.get(room) !== request) return;
        if (authorized) {
          await socket.join(room);
          if (!socket.connected || joining.get(room) !== request) { void socket.leave(room); return; }
        } else leave(room);
        ack({ ok: authorized });
      } catch {
        if (joining.get(room) === request) leave(room);
        ack({ ok: false });
      } finally {
        if (joining.get(room) === request) joining.delete(room);
      }
    });

    socket.on('chat:unsubscribe', (payload: unknown) => {
      const chat = chatSchema.safeParse(payload);
      if (chat.success) leave(chatRoom(me.collegeId, chat.data.tripId));
    });

    const fleetRoom = `college:${me.collegeId}:fleet`;
    socket.on('fleet:unsubscribe', () => leave(fleetRoom));
    socket.on('fleet:subscribe', async (_payload: unknown, ack?: Ack) => {
      if (typeof ack !== 'function') return;
      if (!allowSubscribe()) return ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many subscription requests.' } });
      if (me.role !== 'admin') {
        return ack?.({ ok: false, error: { code: 'FORBIDDEN', message: 'Admins only.' } });
      }
      const request = Symbol();
      joining.set(fleetRoom, request);
      const current = () => socket.connected && joining.get(fleetRoom) === request;
      try {
        // Join first, then read: see route:subscribe for why the order matters.
        await socket.join(fleetRoom);
        if (!current()) { void socket.leave(fleetRoom); return; }
        const rows = await fleetRows(db);
        if (!current()) { void socket.leave(fleetRoom); return; }
        const now = Date.now();
        ack?.({ ok: true, buses: rows.map((r) => toBusLive(r, now, deps.thresholds)), serverTime: new Date(now).toISOString() });
      } catch {
        if (!current()) return;
        leave(fleetRoom);
        ack?.({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live fleet is temporarily unavailable.' } });
      } finally {
        if (current()) joining.delete(fleetRoom);
      }
    });
  });

  function platformRoomSockets(room: string): Socket[] {
    return Array.from(io.sockets.adapter.rooms.get(room) ?? [], (id) => io.sockets.sockets.get(id))
      .filter((socket): socket is Socket => socket !== undefined);
  }

  async function authorizedPlatform(sockets: Socket[]): Promise<Socket[]> {
    if (!sockets.length) return [];
    try {
      const valid = await validPlatformSockets(deps.db, [...new Set(sockets.map((s) => (s.data as SocketData).sessionHash))]);
      return sockets.filter((socket) => {
        if (!socket.connected) return false;
        if (valid.has((socket.data as SocketData).sessionHash)) return true;
        socket.disconnect(true);
        return false;
      });
    } catch {
      for (const socket of sockets) socket.disconnect(true);
      return [];
    }
  }

  // Only platform-wide viewers need this fan-out. Reauthorize each batch,
  // never cache permissions between deliveries. Under database backpressure
  // keep at most one pending version per bus rather than a telemetry queue.
  const pendingFleet = new Map<number, BusLive>();
  let delivery: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  function scheduleFleetDelivery() {
    if (closed || delivery || checking || !pendingFleet.size) return;
    delivery = setTimeout(() => {
      delivery = undefined;
      checking = true;
      const batch = [...pendingFleet.values()];
      pendingFleet.clear();
      void authorizedPlatform(platformRoomSockets(PLATFORM_FLEET)).then(sockets => {
        if (closed) return;
        for (const socket of sockets) {
          if (!socket.connected || !socket.rooms.has(PLATFORM_FLEET)) continue;
          for (const bus of batch) socket.emit('bus:update', bus);
        }
      }).finally(() => {
        checking = false;
        scheduleFleetDelivery();
      });
    }, 40);
    delivery.unref();
  }

  function publishPlatform(room: string, event: 'fleet:invalidated' | 'operations:changed', payload: unknown): void {
    void authorizedPlatform(platformRoomSockets(room)).then((sockets) => {
      for (const socket of sockets) {
        if (socket.rooms.has(room)) socket.emit(event, payload);
      }
    });
  }

  // Close idle platform sockets even while the fleet is quiet. No socket operation touches last_active_at.
  const platformSweep = setInterval(() => void authorizedPlatform(platformRoomSockets('platform:sessions')), 2_000);
  platformSweep.unref();

  // Also catch revocations from another process or database maintenance.
  let consecutiveSweepFailures = 0;
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  async function revalidateSockets() {
    const connected = [...io.sockets.sockets.values()].filter((s) => (s.data as SocketData).scope === 'college');
    if (!connected.length) {
      consecutiveSweepFailures = 0;
      return;
    }
    try {
      const hashes = [...new Set(connected.map((socket) => (socket.data as SocketData).sessionHash))];
      const { rows } = await deps.db.query<{ token_hash: string; user_id: number; college_id: number; role: string }>(
        `SELECT s.token_hash, u.id AS user_id, u.college_id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
         JOIN colleges c ON c.id = u.college_id AND c.status = 'active'
         WHERE s.scope = 'college' AND s.token_hash = ANY($1::text[]) AND s.revoked_at IS NULL AND s.expires_at > now()
           AND u.status = 'active' AND NOT u.must_change_password`,
        [hashes]
      );
      consecutiveSweepFailures = 0;
      clearTimeout(recheckTimer);
      recheckTimer = undefined;
      const valid = new Map(rows.map(row => [row.token_hash, row]));
      for (const socket of connected) {
        const me = socket.data as SocketData;
        const current = valid.get(me.sessionHash);
        if (!current || current.user_id !== me.userId || current.college_id !== me.collegeId || current.role !== me.role) {
          socket.disconnect(true);
        }
      }
    } catch {
      consecutiveSweepFailures += 1;
      // Tolerate one transient DB blip (rechecking in 5s) to prevent mass-disconnect storms;
      // fail closed on the second consecutive failure.
      if (consecutiveSweepFailures >= 2) {
        for (const socket of connected) socket.disconnect(true);
      } else if (!closed && !recheckTimer) {
        recheckTimer = setTimeout(() => {
          recheckTimer = undefined;
          void revalidateSockets();
        }, 5_000);
        recheckTimer.unref();
      }
    }
  }

  const sweep = setInterval(() => void revalidateSockets(), 30_000);
  sweep.unref();

  // Revocations from any process or instance arrive here through LISTEN/NOTIFY and close the
  // matching sockets at once. The periodic sweep above remains the fallback for a missed message.
  let listener: ListenerHandle | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDelay = 1_000;
  let closed = false;
  const onRevocation = (message: { channel: string; payload?: string }) => {
    if (message.channel !== REVOCATION_CHANNEL || !message.payload) return;
    let parsed: { userId?: unknown; sessionHash?: unknown; collegeId?: unknown };
    try {
      parsed = JSON.parse(message.payload);
    } catch {
      return;
    }
    // A college suspension or archival closes every socket for that college, on every instance.
    if (typeof parsed.collegeId === 'number') {
      io.in(`college-all:${parsed.collegeId}`).disconnectSockets(true);
      publishPlatform(PLATFORM_FLEET, 'fleet:invalidated', {});
    }
    if (typeof parsed.userId === 'number') io.in([`user:${parsed.userId}`, `platform:user:${parsed.userId}`]).disconnectSockets(true);
    if (typeof parsed.sessionHash === 'string') io.in(`session:${parsed.sessionHash}`).disconnectSockets(true);
  };
  const dropListener = () => {
    const broken = listener;
    listener = null;
    if (broken) {
      broken.client.removeAllListeners();
      broken.close();
    }
  };
  const acquire: () => Promise<ListenerHandle> = deps.listener ?? (async () => {
    const pooled = await deps.db.connect();
    return { client: pooled, close: () => pooled.release(true) };
  });
  const listen = async (): Promise<void> => {
    if (closed) return;
    try {
      const handle = await acquire();
      // Shutdown may have started while the connection was being opened. Release it, or the pool never drains.
      if (closed) {
        handle.close();
        return;
      }
      listener = handle;
      handle.client.on('notification', onRevocation);
      handle.client.on('error', () => reconnect());
      handle.client.on('end', () => reconnect());
      await handle.client.query(`LISTEN ${REVOCATION_CHANNEL}`);
      reconnectDelay = 1_000;
    } catch {
      reconnect();
    }
  };
  const reconnect = () => {
    if (closed) return;
    dropListener();
    if (reconnectTimer) return;
    const waitMs = Math.round(reconnectDelay * (0.8 + Math.random() * 0.4));
    reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
    // Sockets may have missed revocations while the listener was down; the sweep covers that gap.
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void listen();
    }, waitMs);
    reconnectTimer.unref();
  };
  void listen();

  const notifyUser = (userId: number, event: string, payload: unknown): void => {
    io.in(`user:${userId}`).emit(event, payload);
  };

  return {
    /** Tells a user's open sockets about an assignment change addressed to them. */
    notifyUser,
    publishOperation(collegeId, change) {
      const ids = Array.isArray(collegeId) ? collegeId : [collegeId];
      if (!ids.length) return;
      const rooms = ids.map((id) => change === 'incidents' ? `college:${id}:operators` : `college-all:${id}`);
      io.to(rooms).emit('operations:changed', change);
      publishPlatform(PLATFORM_OPERATIONS, 'operations:changed', change);
    },
    /**
     * Ends a driver's route subscription after their assignment is released: the driver is
     * told first (so the client can refetch and stop tracking), then the socket leaves the
     * driver route room so no later protected update can reach it through that room.
     */
    releaseDriverRoute(userId: number, routeId: number): void {
      const room = driverRoom(userId, routeId);
      for (const id of io.sockets.adapter.rooms.get(`user:${userId}`) ?? []) {
        const socket = io.sockets.sockets.get(id);
        if (socket) pendingDriverJoins.get(socket)?.delete(room);
      }
      notifyUser(userId, 'assignment:released', { routeId });
      io.in(`user:${userId}`).socketsLeave(room);
    },
    publishBus(bus: BusLive, collegeId: number, _driverId?: number, previousRouteId?: number | null): void {
      const rooms = [`college:${collegeId}:fleet`];
      if (bus.routeId !== null) {
        rooms.push(routeRoom(collegeId, bus.routeId, 'admin'));
        // Never trust the driver from a prior write to still own this bus.
        const recipient = assignedRecipient(bus);
        if (recipient !== undefined) {
          rooms.push(routeRoom(collegeId, bus.routeId, 'student'), driverRoom(recipient, bus.routeId));
        }
      }
      io.to(rooms).emit('bus:update', bus);
      if (io.sockets.adapter.rooms.get(PLATFORM_FLEET)?.size &&
          bus.version > (pendingFleet.get(bus.busId)?.version ?? -1)) {
        pendingFleet.set(bus.busId, bus);
        scheduleFleetDelivery();
      }
      // The previous route's subscribers only learn that the bus is no longer theirs. The new route's
      // data is not sent to them.
      if (previousRouteId !== undefined && previousRouteId !== null && previousRouteId !== bus.routeId) {
        io.to([routeRoom(collegeId, previousRouteId, 'admin'), routeRoom(collegeId, previousRouteId, 'student')]).emit('bus:removed', {
          busId: bus.busId, routeId: previousRouteId, version: bus.version, serverTime: bus.serverTime
        });
      }
    },
    invalidateStudentFleet(collegeId: number): void {
      io.to(`college:${collegeId}:students`).emit('fleet:invalidated', {});
      publishPlatform(PLATFORM_FLEET, 'fleet:invalidated', {});
    },
    publishChat(collegeId: number, tripId: number): void {
      io.to(chatRoom(collegeId, tripId)).emit('chat:changed', tripId);
    },
    disconnectUser(userId: number): void {
      io.in([`user:${userId}`, `platform:user:${userId}`]).disconnectSockets(true);
    },
    disconnectSession(sessionHash: string): void {
      io.in(`session:${sessionHash}`).disconnectSockets(true);
    },
    async close(): Promise<void> {
      closed = true;
      clearTimeout(delivery);
      clearTimeout(reconnectTimer);
      clearTimeout(recheckTimer);
      pendingFleet.clear();
      clearInterval(sweep);
      clearInterval(platformSweep);
      dropListener();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  };
}
