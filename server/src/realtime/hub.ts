import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import cookie from 'cookie';
import { z } from 'zod';
import type { BusLive } from '@campusbus/shared';
import type { Db } from '../db.js';
import { findSession, SESSION_COOKIE } from '../lib/sessions.js';
import { routeSnapshot, fleetRows, toBusLive } from '../services/live.js';

export interface LiveHub {
  publishBus(bus: BusLive): void;
  disconnectUser(userId: number): void;
  close(): Promise<void>;
}

interface SocketData {
  userId: number;
  role: 'student' | 'driver' | 'admin';
  expiresAt: number;
}

const routeIdSchema = z.strictObject({ routeId: z.number().int().positive() });
type Ack = (response: { ok: true; buses: BusLive[]; serverTime: string } | { ok: false; error: { code: string; message: string } }) => void;

/**
 * Socket.IO fan-out. Clients authenticate with the same session cookie as the REST API.
 * Rooms: route:<id> for anyone signed in (active routes only), fleet for admins only,
 * user:<id> so that disabling an account can disconnect its sockets.
 */
export function attachRealtime(
  httpServer: HttpServer,
  deps: { db: Db; allowedOrigins: string[]; sessionTtlMs: number }
): LiveHub {
  const allowed = new Set(deps.allowedOrigins);
  const io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: false,
    cors: { origin: deps.allowedOrigins, credentials: true },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000
  });

  io.use(async (socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin !== undefined && !allowed.has(origin)) return next(new Error('FORBIDDEN_ORIGIN'));
    const header = socket.handshake.headers.cookie ?? '';
    const token = cookie.parse(header)[SESSION_COOKIE];
    if (!token) return next(new Error('UNAUTHENTICATED'));
    const s = await findSession(deps.db, token);
    if (!s || s.userStatus !== 'active') return next(new Error('UNAUTHENTICATED'));
    if (s.mustChangePassword) return next(new Error('PASSWORD_CHANGE_REQUIRED'));
    const data: SocketData = { userId: s.userId, role: s.role, expiresAt: Date.now() + deps.sessionTtlMs };
    socket.data = data as unknown as Record<string, unknown>;
    next();
  });

  io.on('connection', (socket: Socket) => {
    const me = socket.data as unknown as SocketData;
    socket.join(`user:${me.userId}`);

    socket.on('route:subscribe', async (payload: unknown, ack?: Ack) => {
      try {
        const { routeId } = routeIdSchema.parse(payload);
        const { rows } = await deps.db.query<{ status: string }>('SELECT status FROM routes WHERE id = $1', [routeId]);
        const route = rows[0];
        if (!route || (route.status !== 'active' && me.role !== 'admin')) {
          return ack?.({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } });
        }
        await socket.join(`route:${routeId}`);
        const buses = await routeSnapshot(deps.db, routeId);
        ack?.({ ok: true, buses, serverTime: new Date().toISOString() });
      } catch {
        ack?.({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Invalid route.' } });
      }
    });

    socket.on('route:unsubscribe', (payload: unknown) => {
      const parsed = routeIdSchema.safeParse(payload);
      if (parsed.success) void socket.leave(`route:${parsed.data.routeId}`);
    });

    socket.on('fleet:subscribe', async (_payload: unknown, ack?: Ack) => {
      if (me.role !== 'admin') {
        return ack?.({ ok: false, error: { code: 'FORBIDDEN', message: 'Admins only.' } });
      }
      await socket.join('fleet');
      const rows = await fleetRows(deps.db);
      const now = Date.now();
      ack?.({ ok: true, buses: rows.map((r) => toBusLive(r, now)), serverTime: new Date(now).toISOString() });
    });
  });

  // Sessions expire while sockets stay open; sweep them out.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const s of io.sockets.sockets.values()) {
      if ((s.data as unknown as SocketData).expiresAt < now) s.disconnect(true);
    }
  }, 60_000);
  sweep.unref();

  return {
    publishBus(bus: BusLive): void {
      const rooms = ['fleet'];
      if (bus.routeId !== null) rooms.push(`route:${bus.routeId}`);
      io.to(rooms).emit('bus:update', bus);
    },
    disconnectUser(userId: number): void {
      io.in(`user:${userId}`).disconnectSockets(true);
    },
    async close(): Promise<void> {
      clearInterval(sweep);
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  };
}
