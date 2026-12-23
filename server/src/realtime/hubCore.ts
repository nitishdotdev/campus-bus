import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import type { BusLive, FreshnessThresholds } from '@campusbus/shared';
import type pg from 'pg';
import { REVOCATION_CHANNEL, type SessionScope } from '../lib/sessions.js';
import { validSocketTicket } from '../lib/socketTicketShape.js';
import { assignedRecipient } from '../services/liveAudience.js';

export type OperationChange = 'announcements' | 'incidents' | 'transport';

export interface LiveHub {
  publishOperation(collegeId: number | number[], change: OperationChange): void;
  /**
   * Publishes a bus's state to the fleet and to its current route. When the bus was previously live on
   * another route, that route's subscribers receive a scoped removal (no data about the new route).
   */
  publishBus(bus: BusLive, collegeId: number, driverId?: number, previousRouteId?: number | null, audienceDriverId?: number): void;
  /** Tells a college's students to refetch their fleet. Carries no data, so it can be sent to all students. */
  invalidateStudentFleet(collegeId: number): void;
  notifyUser(userId: number, event: string, payload: unknown, collegeId?: number): void;
  releaseDriverRoute(userId: number, routeId: number, collegeId?: number): void;
  publishChat(collegeId: number, tripId: number): void;
  disconnectUser(userId: number, collegeId?: number): void;
  disconnectSession(sessionHash: string, collegeId?: number): void;
  revokeCollege?(collegeId: number): void;
  /** Untrusted database notifications only request bounded authoritative revalidation. */
  revalidateSessions?(): void;
  close(): Promise<void>;
}

export interface SocketData {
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
const driverRoom = (collegeId: number, driverId: number, routeId: number) => `college:${collegeId}:driver-route:${driverId}:${routeId}`;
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

export interface RealtimeAuthority {
  consume(ticket: string, origin: string): Promise<SocketData | undefined>;
  authorizeRoute(me: SocketData, routeId: number): Promise<boolean>;
  routeSnapshot(me: SocketData, routeId: number): Promise<BusLive[] | null | undefined>;
  authorizeChat(me: SocketData, tripId: number): Promise<boolean>;
  fleetSnapshot(me: SocketData): Promise<{ buses: BusLive[]; serverTime: string }>;
  platformFleetSnapshot(): Promise<{ buses: BusLive[]; serverTime: string }>;
  /** Isolated gateways resolve tenant hints using platform-owned canonical state. */
  platformBusSnapshots?(keys: {collegeId:number;busId:number}[]): Promise<BusLive[]>;
  validPlatform(hashes: string[]): Promise<Set<string>>;
  validCollege(hashes: string[]): Promise<{ token_hash: string; user_id: number; college_id: number; role: string }[]>;
}


export function attachRealtimeWithAuthority(
  httpServer: HttpServer,
  deps: {
    authority: RealtimeAuthority;
    allowedOrigins: string[];
    thresholds?: FreshnessThresholds;
    /** Optional listener only for authorized legacy local tests. */
    listener?: () => Promise<ListenerHandle>;
  }
): LiveHub {
  const authority = deps.authority;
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
      const session = await authority.consume(ticket, origin);
      if (!session) return next(new Error('UNAUTHENTICATED'));
      socket.data = session;
      next();
    } catch {
      next(new Error('LIVE_UNAVAILABLE'));
    }
  });

  // Tracks active and in-flight room ownership per socket so a stale subscribe
  // handler that finishes after unsubscribe + resubscribe never evicts the newer
  // subscription from the room, and so releaseDriverRoute cancels in-flight joins.
  const activeSocketRooms = new WeakMap<Socket, Map<string, symbol>>();
  io.on('connection', (socket: Socket) => {
    const me = socket.data as unknown as SocketData;
    const roomOwners = new Map<string, symbol>();
    if (me.scope === 'college' && me.role === 'driver') activeSocketRooms.set(socket, roomOwners);
    const leave = (room: string) => {
      roomOwners.delete(room);
      void socket.leave(room);
    };
    const leaveIfUnowned = (room: string) => {
      if (socket.connected && !roomOwners.has(room)) void socket.leave(room);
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
        roomOwners.set(PLATFORM_OPERATIONS, request);
        const current = () => socket.connected && roomOwners.get(PLATFORM_OPERATIONS) === request;
        try {
          if (!(await authorizedPlatform([socket])).length || !current()) return;
          await socket.join(PLATFORM_OPERATIONS);
          if (!current()) { leaveIfUnowned(PLATFORM_OPERATIONS); return; }
          ack({ ok: true });
        } catch {
          if (!current()) return;
          leave(PLATFORM_OPERATIONS);
          ack({ ok: false });
        }
      });
      socket.on('platform:fleet:subscribe', async (_payload: unknown, ack?: Ack) => {
        if (typeof ack !== 'function') return;
        if (!allowSubscribe()) return ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many subscription requests.' } });
        const request = Symbol();
        roomOwners.set(PLATFORM_FLEET, request);
        const current = () => socket.connected && roomOwners.get(PLATFORM_FLEET) === request;
        try {
          if (!(await authorizedPlatform([socket])).length || !current()) return;
          await socket.join(PLATFORM_FLEET);
          if (!current()) { leaveIfUnowned(PLATFORM_FLEET); return; }
          const snapshot = await authority.platformFleetSnapshot();
          if (!current()) { leaveIfUnowned(PLATFORM_FLEET); return; }
          if ((await authorizedPlatform([socket])).length && current()) ack({ ok: true, ...snapshot });
        } catch {
          if (!current()) return;
          leave(PLATFORM_FLEET);
          ack({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live fleet is temporarily unavailable.' } });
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
    socket.join([`user:${me.userId}`, `session:${me.sessionHash}`, `college-all:${me.collegeId}`]);
    // Students receive invalidation signals for the whole college fleet; see invalidateStudentFleet.
    if (me.role === 'admin') void socket.join(`college:${me.collegeId}:operators`);
    if (me.role === 'student') socket.join(`college:${me.collegeId}:students`);
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, me.expiresAt - Date.now()));
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));

    const roomFor = (routeId: number) => me.role === 'driver'
      ? driverRoom(me.collegeId, me.userId, routeId)
      : routeRoom(me.collegeId, routeId, me.role);
    socket.on('route:subscribe', async (payload: unknown, ack?: Ack) => {
      if (typeof ack !== 'function') return;
      if (!allowSubscribe()) return ack({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many subscription requests.' } });
      const parsed = routeIdSchema.safeParse(payload);
      if (!parsed.success) return ack({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Invalid route.' } });
      const { routeId } = parsed.data;
      const room = roomFor(routeId);
      const request = Symbol();
      roomOwners.set(room, request);
      const current = () => socket.connected && roomOwners.get(room) === request;
      const denied = () => {
        leave(room);
        ack({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } });
      };
      try {
        // Authorize before joining. Then read a fresh snapshot inside the room so
        // a concurrent update is delivered even if it happens during the read.
        const authorized = await authority.authorizeRoute(me, routeId);
        if (!current()) return;
        if (!authorized) return denied();
        await socket.join(room);
        if (!current()) { leaveIfUnowned(room); return; }
        const buses = await authority.routeSnapshot(me, routeId);
        if (!current()) { leaveIfUnowned(room); return; }
        if (!buses) return denied();
        ack({ ok: true, buses, serverTime: new Date().toISOString() });
      } catch {
        if (!current()) return;
        leave(room);
        ack({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live route is temporarily unavailable.' } });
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
      roomOwners.set(room, request);
      const current = () => socket.connected && roomOwners.get(room) === request;
      try {
        const authorized = await authority.authorizeChat(me, tripId);
        if (!current()) return;
        if (authorized) {
          await socket.join(room);
          if (!current()) { leaveIfUnowned(room); return; }
        } else leave(room);
        ack({ ok: authorized });
      } catch {
        if (!current()) return;
        leave(room);
        ack({ ok: false });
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
      roomOwners.set(fleetRoom, request);
      const current = () => socket.connected && roomOwners.get(fleetRoom) === request;
      try {
        // Join first, then read: see route:subscribe for why the order matters.
        await socket.join(fleetRoom);
        if (!current()) { leaveIfUnowned(fleetRoom); return; }
        const snapshot = await authority.fleetSnapshot(me);
        if (!current()) { leaveIfUnowned(fleetRoom); return; }
        ack?.({ ok: true, ...snapshot });
      } catch {
        if (!current()) return;
        leave(fleetRoom);
        ack?.({ ok: false, error: { code: 'LIVE_UNAVAILABLE', message: 'Live fleet is temporarily unavailable.' } });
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
      const valid = await authority.validPlatform([...new Set(sockets.map((s) => (s.data as SocketData).sessionHash))]);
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
  const pendingFleet = new Map<string,{collegeId:number;busId:number;bus?:BusLive}>();
  let fleetOverflow=false;
  let delivery: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  function scheduleFleetDelivery() {
    if (closed || delivery || checking || (!pendingFleet.size&&!fleetOverflow)) return;
    delivery = setTimeout(() => {
      delivery = undefined;
      checking = true;
      const entries=[...pendingFleet].slice(0,64);
      for(const [key] of entries)pendingFleet.delete(key);
      const batch=entries.map(([,entry])=>entry);
      const overflow=fleetOverflow;
      fleetOverflow=false;
      void (async()=>{
        if(closed||!platformRoomSockets(PLATFORM_FLEET).length)return;
        let buses:BusLive[];
        try {
          buses = authority.platformBusSnapshots && batch.length
            ? await authority.platformBusSnapshots(batch.map(({collegeId,busId})=>({collegeId,busId})))
            : authority.platformBusSnapshots ? [] : batch.flatMap(({bus})=>bus?[bus]:[]);
        } catch {
          // Do not fall back to untrusted tenant data on a platform read failure.
          buses=[];
        }
        const sockets=await authorizedPlatform(platformRoomSockets(PLATFORM_FLEET));
        if(closed)return;
        for (const socket of sockets) {
          if (!socket.connected || !socket.rooms.has(PLATFORM_FLEET)) continue;
          for (const bus of buses) socket.emit('bus:update', bus);
          if(overflow)socket.emit('fleet:invalidated',{});
        }
      })().finally(() => {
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
      const rows = await authority.validCollege(hashes);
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

  let dirtyTimer: ReturnType<typeof setTimeout> | undefined;
  let dirtyCheck = false, dirtyAgain = false;
  const revalidateSessions = () => {
    if (closed) return;
    if (dirtyCheck) { dirtyAgain = true; return; }
    if (dirtyTimer) return;
    dirtyTimer = setTimeout(() => {
      dirtyTimer = undefined;
      dirtyCheck = true;
      void Promise.all([revalidateSockets(), authorizedPlatform(platformRoomSockets('platform:sessions'))]).finally(() => {
        dirtyCheck = false;
        if (dirtyAgain) { dirtyAgain = false; revalidateSessions(); }
      });
    }, 1_000);
    dirtyTimer.unref();
  };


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
  const acquire=deps.listener;
  const listen = async (): Promise<void> => {
    if (closed || !acquire) return;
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

  const scopedSockets = (room: string, collegeId: number) => platformRoomSockets(room).filter(socket => {
    const me = socket.data as SocketData;
    return me.scope === 'college' && me.collegeId === collegeId;
  });
  const notifyUser = (userId: number, event: string, payload: unknown, collegeId?: number): void => {
    if (collegeId === undefined) io.in(`user:${userId}`).emit(event, payload);
    else for (const socket of scopedSockets(`user:${userId}`, collegeId)) socket.emit(event, payload);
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
    releaseDriverRoute(userId: number, routeId: number, collegeId?: number): void {
      const sockets = collegeId === undefined ? platformRoomSockets(`user:${userId}`) : scopedSockets(`user:${userId}`, collegeId);
      for (const socket of sockets) {
        const room = driverRoom((socket.data as SocketData).collegeId, userId, routeId);
        activeSocketRooms.get(socket)?.delete(room);
        socket.emit('assignment:released', { routeId });
        void socket.leave(room);
      }
    },
    publishBus(bus: BusLive, collegeId: number, _driverId?: number, previousRouteId?: number | null, audienceDriverId?: number): void {
      const rooms = [`college:${collegeId}:fleet`];
      if (bus.routeId !== null) {
        rooms.push(routeRoom(collegeId, bus.routeId, 'admin'));
        // Never trust the driver from a prior write to still own this bus.
        const recipient = assignedRecipient(bus) ?? audienceDriverId;
        if (recipient !== undefined) {
          rooms.push(routeRoom(collegeId, bus.routeId, 'student'), driverRoom(collegeId, recipient, bus.routeId));
        }
      }
      io.to(rooms).emit('bus:update', bus);
      if (io.sockets.adapter.rooms.get(PLATFORM_FLEET)?.size) {
        const key=`${collegeId}:${bus.busId}`;
        const previous=pendingFleet.get(key);
        // When canonical projection is enabled, payload version cannot
        // suppress a valid later hint. Bound pending keys across tenants.
        if(previous||pendingFleet.size<512){
          if(authority.platformBusSnapshots)pendingFleet.set(key,{collegeId,busId:bus.busId});
          else if(!previous?.bus||bus.version>previous.bus.version)pendingFleet.set(key,{collegeId,busId:bus.busId,bus});
        } else fleetOverflow=true;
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
    disconnectUser(userId: number, collegeId?: number): void {
      if (collegeId === undefined) io.in([`user:${userId}`, `platform:user:${userId}`]).disconnectSockets(true);
      else for (const socket of scopedSockets(`user:${userId}`, collegeId)) socket.disconnect(true);
    },
    disconnectSession(sessionHash: string, collegeId?: number): void {
      if (collegeId === undefined) io.in(`session:${sessionHash}`).disconnectSockets(true);
      else for (const socket of scopedSockets(`session:${sessionHash}`, collegeId)) socket.disconnect(true);
    },
    revokeCollege(collegeId) {
      io.in(`college-all:${collegeId}`).disconnectSockets(true);
      publishPlatform(PLATFORM_FLEET, 'fleet:invalidated', {});
    },
    revalidateSessions,
    async close(): Promise<void> {
      closed = true;
      clearTimeout(dirtyTimer);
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
