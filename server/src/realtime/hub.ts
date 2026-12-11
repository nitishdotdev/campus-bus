import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { isChatMember } from '../services/chat.js';
import type { BusLive } from '@campusbus/shared';
import pg from 'pg';
import { collegeDb, type Db } from '../db.js';
import { REVOCATION_CHANNEL } from '../lib/sessions.js';
import { consumeSocketTicket, validSocketTicket } from '../lib/socketTickets.js';
import { driverRouteSnapshot, routeSnapshot, studentRouteSnapshot, fleetRows, toBusLive } from '../services/live.js';

export interface LiveHub {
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
}

const chatRoom = (collegeId: number, tripId: number) => `college:${collegeId}:chat:${tripId}`;
const chatSchema = z.strictObject({ tripId: z.number().int().positive() });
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
        userId: session.user_id, collegeId: session.college_id, role: session.role, sessionHash: session.token_hash, expiresAt: session.expires_at.getTime()
      };
      socket.data = data;
      next();
    } catch {
      next(new Error('LIVE_UNAVAILABLE'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const me = socket.data as unknown as SocketData;
    const db = collegeDb(deps.db, me.collegeId);
    socket.join([`user:${me.userId}`, `session:${me.sessionHash}`, `college-all:${me.collegeId}`]);
    // Students receive invalidation signals for the whole college fleet; see invalidateStudentFleet.
    if (me.role === 'student') socket.join(`college:${me.collegeId}:students`);
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, me.expiresAt - Date.now()));
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));

    socket.on('route:subscribe', async (payload: unknown, ack?: Ack) => {
      try {
        const { routeId } = routeIdSchema.parse(payload);
        if (me.role === 'driver') {
          // Join before reading the snapshot: an update published while the snapshot is
          // being read is then delivered too, and the client keeps the newer version.
          await socket.join(driverRoom(me.userId, routeId));
          const buses = await driverRouteSnapshot(db, routeId, me.userId);
          if (!buses) {
            void socket.leave(driverRoom(me.userId, routeId));
            return ack?.({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } });
          }
          return ack?.({ ok: true, buses, serverTime: new Date().toISOString() });
        }
        const { rows } = await db.query<{ status: string }>('SELECT status FROM routes WHERE id = $1', [routeId]);
        const route = rows[0];
        if (!route || (route.status !== 'active' && me.role !== 'admin')) {
          return ack?.({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } });
        }
        await socket.join(`college:${me.collegeId}:route:${routeId}`);
        // A student gets the same availability rule as GET /api/buses and GET /api/routes/:id/live.
        const buses = me.role === 'admin'
          ? await routeSnapshot(db, routeId)
          : await studentRouteSnapshot(db, routeId);
        ack?.({ ok: true, buses, serverTime: new Date().toISOString() });
      } catch {
        ack?.({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Invalid route.' } });
      }
    });

    socket.on('route:unsubscribe', (payload: unknown) => {
      const parsed = routeIdSchema.safeParse(payload);
      if (parsed.success) void socket.leave(me.role === 'driver' ? driverRoom(me.userId, parsed.data.routeId) : `college:${me.collegeId}:route:${parsed.data.routeId}`);
    });

    socket.on('chat:subscribe', async (payload: unknown, ack?: (result: { ok: boolean }) => void) => {
      try {
        const { tripId } = chatSchema.parse(payload);
        const authorized = me.role === 'student' && await isChatMember(db, tripId, me.userId);
        if (authorized) await socket.join(chatRoom(me.collegeId, tripId));
        ack?.({ ok: authorized });
      } catch {
        ack?.({ ok: false });
      }
    });

    socket.on('chat:unsubscribe', (payload: unknown) => {
      const chat = chatSchema.safeParse(payload);
      if (chat.success) void socket.leave(chatRoom(me.collegeId, chat.data.tripId));
    });

    socket.on('fleet:subscribe', async (_payload: unknown, ack?: Ack) => {
      if (me.role !== 'admin') {
        return ack?.({ ok: false, error: { code: 'FORBIDDEN', message: 'Admins only.' } });
      }
      try {
        // Join first, then read: see route:subscribe for why the order matters.
        await socket.join(`college:${me.collegeId}:fleet`);
        const rows = await fleetRows(db);
        const now = Date.now();
        ack?.({ ok: true, buses: rows.map((r) => toBusLive(r, now)), serverTime: new Date(now).toISOString() });
      } catch {
        void socket.leave(`college:${me.collegeId}:fleet`);
        ack?.({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live fleet is temporarily unavailable.' } });
      }
    });
  });

  // Also catch revocations from another process or database maintenance.
  async function revalidateSockets() {
    const connected = [...io.sockets.sockets.values()];
    if (!connected.length) return;
    try {
      const hashes = connected.map((socket) => (socket.data as SocketData).sessionHash);
      const { rows } = await deps.db.query<{ token_hash: string }>(
        `SELECT s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ANY($1::text[]) AND s.revoked_at IS NULL AND s.expires_at > now()
           AND u.status = 'active' AND NOT u.must_change_password`,
        [hashes]
      );
      const valid = new Set(rows.map(({ token_hash }) => token_hash));
      for (const socket of connected) {
        if (!valid.has((socket.data as SocketData).sessionHash)) socket.disconnect(true);
      }
    } catch {
      for (const socket of connected) socket.disconnect(true);
    }
  }

  const sweep = setInterval(() => void revalidateSockets(), 30_000);
  sweep.unref();

  // Revocations from any process or instance arrive here through LISTEN/NOTIFY and close the
  // matching sockets at once. The periodic sweep above remains the fallback for a missed message.
  let listener: ListenerHandle | null = null;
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
    if (typeof parsed.collegeId === 'number') io.in(`college-all:${parsed.collegeId}`).disconnectSockets(true);
    if (typeof parsed.userId === 'number') io.in(`user:${parsed.userId}`).disconnectSockets(true);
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
    } catch {
      reconnect();
    }
  };
  const reconnect = () => {
    if (closed) return;
    dropListener();
    // Sockets may have missed revocations while the listener was down; the sweep covers that gap.
    setTimeout(() => void listen(), 1_000).unref();
  };
  void listen();

  const notifyUser = (userId: number, event: string, payload: unknown): void => {
    io.in(`user:${userId}`).emit(event, payload);
  };

  return {
    /** Tells a user's open sockets about an assignment change addressed to them. */
    notifyUser,
    /**
     * Ends a driver's route subscription after their assignment is released: the driver is
     * told first (so the client can refetch and stop tracking), then the socket leaves the
     * driver route room so no later protected update can reach it through that room.
     */
    releaseDriverRoute(userId: number, routeId: number): void {
      notifyUser(userId, 'assignment:released', { routeId });
      io.in(`user:${userId}`).socketsLeave(driverRoom(userId, routeId));
    },
    publishBus(bus: BusLive, collegeId: number, driverId?: number, previousRouteId?: number | null): void {
      const rooms = [`college:${collegeId}:fleet`];
      if (bus.routeId !== null) {
        rooms.push(`college:${collegeId}:route:${bus.routeId}`);
        if (driverId !== undefined) rooms.push(driverRoom(driverId, bus.routeId));
      }
      io.to(rooms).emit('bus:update', bus);
      // The previous route's subscribers only learn that the bus is no longer theirs. The new route's
      // data is not sent to them.
      if (previousRouteId !== undefined && previousRouteId !== null && previousRouteId !== bus.routeId) {
        io.to(`college:${collegeId}:route:${previousRouteId}`).emit('bus:removed', {
          busId: bus.busId, routeId: previousRouteId, version: bus.version, serverTime: bus.serverTime
        });
      }
    },
    invalidateStudentFleet(collegeId: number): void {
      io.to(`college:${collegeId}:students`).emit('fleet:invalidated', {});
    },
    publishChat(collegeId: number, tripId: number): void {
      io.to(chatRoom(collegeId, tripId)).emit('chat:changed', tripId);
    },
    disconnectUser(userId: number): void {
      io.in(`user:${userId}`).disconnectSockets(true);
    },
    disconnectSession(sessionHash: string): void {
      io.in(`session:${sessionHash}`).disconnectSockets(true);
    },
    async close(): Promise<void> {
      closed = true;
      clearInterval(sweep);
      dropListener();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  };
}
