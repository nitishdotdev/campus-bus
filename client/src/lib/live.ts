import { currentForecast } from './currentForecast';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { computeTrackingStatus, LiveBusView, type BusLive, type FreshnessThresholds, type TrackingStatus } from '@campusbus/shared';
import { api, ApiError, isDemoTransportActive, isNetworkError, registerProductionLivePause, SOCKET_URL } from './api';
import { demoFleetSnapshot } from '../demo/adapter';
import { useThresholds } from './config';
import { readSignal, releaseReadSignal } from './requestTimeout';

const SOCKET_TICKET_TIMEOUT_MS = 15_000;
const CLOCK_DROP_TOLERANCE_MS = 5_000;
const CLOCK_SAMPLE_WINDOW = 3;

/** Tracks server clock offset without letting single slow replies wind freshness back or NTP jumps wedge it permanently. */
export function createClockObserver() {
  let synchronized = false;
  let offset = 0;
  let recent: number[] = [];
  return {
    current: () => offset,
    observe: (time: string, local = Date.now()): number | null => {
      const sample = Date.parse(time);
      if (!Number.isFinite(sample)) return null;
      const measured = sample - local;
      if (!synchronized) {
        offset = measured;
        recent = [measured];
        synchronized = true;
      } else {
        recent.push(measured);
        if (recent.length > CLOCK_SAMPLE_WINDOW) recent.shift();
        const highestRecent = Math.max(...recent);
        if (measured > offset || offset - highestRecent > CLOCK_DROP_TOLERANCE_MS) {
          offset = measured > offset ? measured : highestRecent;
        }
      }
      return offset;
    }
  };
}

/** True when two projected BusLive records carry identical display-relevant status/forecast fields. */
export function sameForecastState(a: BusLive, b: BusLive): boolean {
  if (a === b) return true;
  if (a.atStopPosition !== b.atStopPosition
    || a.forecastState !== b.forecastState
    || a.etaToNextStopS !== b.etaToNextStopS
    || a.etaUncertaintyS !== b.etaUncertaintyS) {
    return false;
  }
  const fa = a.forecast;
  const fb = b.forecast;
  if (fa === fb) return true;
  if (!fa || !fb) return false;
  if (fa.generatedAt !== fb.generatedAt
    || fa.expiresAt !== fb.expiresAt
    || fa.confidence !== fb.confidence
    || fa.stops.length !== fb.stops.length) {
    return false;
  }
  return fa.stops.every((sa, i) => {
    const sb = fb.stops[i];
    return sb !== undefined
      && sa.position === sb.position
      && sa.etaS === sb.etaS
      && sa.uncertaintyS === sb.uncertaintyS
      && sa.confidence === sb.confidence
      && sa.remainingM === sb.remainingM
      && sa.trend === sb.trend;
  });
}

/** `hideDisabled` drops buses an administrator has disabled, for student-facing views. */
/** Window event fired when the server reports that this user's assignment changed. */
export const ASSIGNMENT_CHANGED_EVENT = 'campusbus:assignment-changed';

/** A student session owns these last-known, server-confirmed route snapshots. */
export type RouteCache = Map<number, Record<number, BusLive>>;

export type LiveScope = { kind: 'route'; routeId: number; hideDisabled?: boolean; routeCache?: RouteCache } | { kind: 'fleet' } | { kind: 'platformFleet' };

interface Snapshot {
  buses: BusLive[];
  serverTime: string;
}

type AckPayload = { ok: boolean; buses?: BusLive[]; serverTime?: string; error?: { code?: string; message: string } };

const POLL_MS = 10_000;
const LIVE_ACK_TIMEOUT_MS = 5_000;
const RETRY_MIN_MS = 800;
const RETRY_MAX_MS = 20_000;
// A release waits this long before closing the socket, so a component that unmounts and mounts again
// in the same tick (React StrictMode in development) keeps the connection instead of issuing a ticket.
const RELEASE_GRACE_MS = 250;

/** One consumer of the shared connection: a mounted hook instance. */
type OperationChange = 'announcements' | 'incidents' | 'transport';

interface Subscriber {
  room?: string;
  onOperation?: (change: OperationChange) => void;
  subscribe: () => void;
  onUpdate: (bus: BusLive) => void;
  /** The bus left a route this subscriber watches; version orders it against other updates. */
  onRemove?: (busId: number, routeId: number, version: number) => void;
  /** The college fleet changed; subscribers that show fleet-wide data should refetch it. */
  onFleetInvalidated?: () => void;
  onRouteReleased?: () => void;
  onChatChange?: (tripId: number) => void;
  onConnection: (connected: boolean) => void;
  onAuthError: (message: string) => void;
}

/**
 * The single Socket.IO connection the browser uses for live tracking. Every hook instance shares it,
 * so navigating between pages reuses one socket and one-use ticket instead of opening a new one per page.
 * A ticket is requested only when a connection is established or genuinely re-established after a drop,
 * with exponential backoff between attempts. A 401 or 403 from the ticket endpoint ends the connection and
 * reports the error to every subscriber, so a revoked session stops reconnecting.
 */
class LiveConnection {
  constructor(private readonly ticketPath = '/api/auth/socket-ticket') {}
  private socket: Socket | null = null;
  private subscribers = new Set<Subscriber>();
  private connected = false;
  private pendingJoins = new Map<string, Set<(response?: AckPayload) => void>>();
  private readonly resume = () => {
    if (!this.socket || this.connected || !this.retryTimer || !this.subscribers.size) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    void this.authenticateAndConnect();
  };
  private authenticatingSocket: Socket | null = null;
  private delay = RETRY_MIN_MS;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  isConnected(): boolean {
    return this.connected;
  }

  add(subscriber: Subscriber): void {
    // The public demo never opens the production realtime connection; its channel answers instead.
    if (isDemoTransportActive()) return;
    this.subscribers.add(subscriber);
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    if (!this.socket) {
      this.open();
    } else if (this.connected) {
      subscriber.onConnection(true);
      subscriber.subscribe();
    } else if (!this.retryTimer && !this.authenticatingSocket && !this.socket.active) {
      this.scheduleRetry();
    }
  }

  remove(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
    const room = subscriber.room;
    if (room && !Array.from(this.subscribers).some(s => s.room === room)) {
      this.pendingJoins.delete(room);
      const [kind, id] = room.split(':');
      if (this.connected && kind === 'route') this.socket?.emit('route:unsubscribe', { routeId: Number(id) });
      if (this.connected && kind === 'fleet') this.socket?.emit('fleet:unsubscribe');
      if (this.connected && kind === 'platformFleet') this.socket?.emit('platform:fleet:unsubscribe');
      if (this.connected && kind === 'platformOperations') this.socket?.emit('platform:operations:unsubscribe');
      if (this.connected && kind === 'chat') this.socket?.emit('chat:unsubscribe', { tripId: Number(id) });
    }
    if (this.subscribers.size === 0 && !this.releaseTimer) {
      this.releaseTimer = setTimeout(() => this.close(), RELEASE_GRACE_MS);
    }
  }

  emit(event: string, payload: unknown, ack: (response: AckPayload) => void): void {
    if (!isDemoTransportActive() && this.socket && this.connected) this.socket.emit(event, payload, ack);
  }

  emitLiveSubscription(room: string, event: string, payload: unknown, ack: (response?: AckPayload) => void): void {
    if (isDemoTransportActive() || !this.socket || !this.connected) {
      ack();
      return;
    }
    // A single ACK can hydrate multiple simultaneous consumers of the same room.
    const pending = this.pendingJoins.get(room);
    if (pending) {
      pending.add(ack);
      return;
    }
    const callbacks = new Set([ack]);
    this.pendingJoins.set(room, callbacks);
    this.socket.timeout(LIVE_ACK_TIMEOUT_MS).emit(event, payload, (error: Error | null, response?: AckPayload) => {
      if (this.pendingJoins.get(room) !== callbacks) return;
      this.pendingJoins.delete(room);
      for (const callback of callbacks) callback(error ? undefined : response);
    });
  }

  private open(): void {
    if (isDemoTransportActive()) return;
    const socket = io(SOCKET_URL, {
      path: '/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: 10_000
    });
    this.socket = socket;
    window.addEventListener('online', this.resume);
    socket.on('connect', () => this.handleConnect(socket));
    socket.on('disconnect', () => this.handleDown(socket));
    socket.on('connect_error', () => this.handleDown(socket));
    socket.on('bus:update', (bus: BusLive) => {
      for (const subscriber of this.subscribers) subscriber.onUpdate(bus);
    });
    socket.on('bus:removed', (payload: { busId: number; routeId: number; version: number }) => {
      for (const subscriber of this.subscribers) subscriber.onRemove?.(payload.busId, payload.routeId, payload.version);
    });
    socket.on('fleet:invalidated', () => {
      for (const subscriber of this.subscribers) subscriber.onFleetInvalidated?.();
    });
    // Assignment changes arrive on the user's own room. Pages refetch their assignment on this event.
    const assignmentChanged = () => window.dispatchEvent(new Event(ASSIGNMENT_CHANGED_EVENT));
    const revoke = () => {
      window.dispatchEvent(new Event('campusbus:driver-revoked'));
      assignmentChanged();
    };
    socket.on('assignment:released', ({ routeId }: { routeId: number }) => {
      const room = `route:${routeId}`;
      this.pendingJoins.delete(room);
      for (const subscriber of this.subscribers) {
        if (subscriber.room === room) subscriber.onRouteReleased?.();
      }
      revoke();
    });
    socket.on('assignment:assigned', assignmentChanged);
    socket.on('assignment:updated', assignmentChanged);
    socket.on('assignment:acknowledged', assignmentChanged);
    socket.on('trip:ended', revoke);
    socket.on('operations:changed', (change: OperationChange) => {
      for (const subscriber of this.subscribers) subscriber.onOperation?.(change);
    });
    socket.on('chat:changed', (tripId: number) => {
      for (const subscriber of this.subscribers) subscriber.onChatChange?.(tripId);
    });
    void this.authenticateAndConnect();
  }

  private async authenticateAndConnect(): Promise<void> {
    const socket = this.socket;
    if (isDemoTransportActive() || !socket || this.authenticatingSocket === socket) return;
    this.authenticatingSocket = socket;
    const signal = readSignal(undefined, SOCKET_TICKET_TIMEOUT_MS);
    try {
      // Each attempt exchanges the same-origin session for a fresh one-use ticket.
      const { ticket } = await api<{ ticket: string }>('POST', this.ticketPath, undefined, signal);
      if (isDemoTransportActive() || this.socket !== socket) return;
      socket.auth = { ticket };
      socket.connect();
    } catch (err) {
      if (this.socket !== socket) return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        this.fail(err.message);
        return;
      }
      this.scheduleRetry();
    } finally {
      releaseReadSignal(signal);
      if (this.authenticatingSocket === socket) this.authenticatingSocket = null;
    }
  }

  private handleConnect(socket: Socket): void {
    if (this.socket !== socket) return;
    socket.auth = {};
    this.connected = true;
    this.delay = RETRY_MIN_MS;
    for (const subscriber of this.subscribers) {
      subscriber.onConnection(true);
      subscriber.subscribe();
    }
  }

  private handleDown(socket: Socket): void {
    if (this.socket !== socket) return;
    socket.auth = {};
    this.connected = false;
    this.pendingJoins.clear();
    for (const subscriber of this.subscribers) subscriber.onConnection(false);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (isDemoTransportActive() || this.subscribers.size === 0 || this.retryTimer) return;
    const socket = this.socket;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.socket === socket && this.subscribers.size > 0 && !this.connected) void this.authenticateAndConnect();
    }, this.delay * (0.8 + Math.random() * 0.2));
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private fail(message: string): void {
    this.teardown();
    if (this === liveConnection) window.dispatchEvent(new Event('campusbus:driver-revoked'));
    for (const subscriber of this.subscribers) subscriber.onAuthError(message);
  }

  private close(): void {
    this.releaseTimer = undefined;
    this.teardown();
  }

  pause(): void {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.authenticatingSocket = null;
    this.teardown();
  }

  private teardown(): void {
    window.removeEventListener('online', this.resume);
    this.pendingJoins.clear();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    this.delay = RETRY_MIN_MS;
    if (socket) {
      socket.off();
      socket.close();
    }
  }
}

const liveConnection = new LiveConnection();
const platformConnection = new LiveConnection('/api/super-admin/socket-ticket');

registerProductionLivePause(() => {
  liveConnection.pause();
  platformConnection.pause();
});

/** The part of a connection that hooks use, so the demo channel can stand in for the production one. */
type LiveChannel = Pick<LiveConnection, 'isConnected' | 'add' | 'remove' | 'emit' | 'emitLiveSubscription'>;

const DEMO_PUSH_MS = 5_000;

/**
 * Live channel used while the public demo is mounted. It reports a connection, answers subscriptions from the
 * visitor's simulated fleet, and pushes simulated bus updates on a fixed interval while anyone is subscribed.
 * No socket is opened and nothing reaches the production realtime server.
 */
class DemoLiveChannel {
  private subscribers = new Set<Subscriber>();
  private timer: ReturnType<typeof setInterval> | undefined;

  isConnected(): boolean {
    return true;
  }

  add(subscriber: Subscriber): void {
    this.subscribers.add(subscriber);
    subscriber.onConnection(true);
    subscriber.subscribe();
    this.timer ??= setInterval(() => this.push(), DEMO_PUSH_MS);
  }

  remove(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
    if (this.subscribers.size === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  emit(): void {
    // The demo has no server-side rooms to join or leave.
  }

  emitLiveSubscription(_room: string, _event: string, payload: unknown, ack: (response?: AckPayload) => void): void {
    const routeId = typeof payload === 'object' && payload !== null && 'routeId' in payload ? Number((payload as { routeId: unknown }).routeId) : undefined;
    const snapshot = demoFleetSnapshot(routeId);
    ack(snapshot ? { ok: true, ...snapshot } : { ok: false, error: { message: 'This demo has ended. Start a new demo to continue.' } });
  }

  private push(): void {
    const snapshot = demoFleetSnapshot();
    if (!snapshot) return;
    for (const subscriber of this.subscribers) {
      for (const bus of snapshot.buses) subscriber.onUpdate(bus);
    }
  }
}

const demoLiveChannel = new DemoLiveChannel();

/**
 * Live bus state for a route or the whole fleet.
 * 1. Loads a REST snapshot for the first paint.
 * 2. Joins the shared Socket.IO connection, and the subscribe acknowledgement carries a fresh snapshot.
 * 3. Merges updates by per-bus version, so a late or replayed message never overwrites newer state.
 * 4. Polls until this scope has an acknowledged live snapshot; platform fallback stays periodic.
 * Freshness is computed on the server's clock (offset learned from serverTime).
 */
type ScopedFleet = { key: string; buses: Record<number, BusLive>; connected: boolean; transportConnected: boolean; loaded: boolean; error: string | null };
const emptyFleet = { buses: {}, connected: false, transportConnected: false, loaded: false, error: null };

export function useLiveBuses(scope: LiveScope | null, thresholdsOverride?: FreshnessThresholds) {
  const configured = useThresholds();
  const thresholds = thresholdsOverride ?? configured;
  const [network, setNetwork] = useState(() => navigator.onLine);
  const [fleet, setFleet] = useState<ScopedFleet>();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const offsetRef = useRef(0);
  const scopeKey = scope?.kind === 'route' ? `route:${scope.routeId}` : scope?.kind;
  // A changed route must not render the previous route's buses or connected/error state
  // while React is still waiting to clean up the previous subscription.
  const { buses, connected: joined, transportConnected, loaded, error } = fleet && fleet.key === scopeKey ? fleet : emptyFleet;

  const connected = joined && (network || isDemoTransportActive());

  useEffect(() => {
    if (scopeKey === undefined) return;
    const online = () => setNetwork(navigator.onLine);
    const tick = setInterval(() => {
      if (!document.hidden || isDemoTransportActive()) setNowMs(Date.now() + offsetRef.current);
    }, 1000);
    window.addEventListener('online', online);
    window.addEventListener('offline', online);
    return () => {
      clearInterval(tick);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', online);
    };
  }, [scopeKey]);

  useEffect(() => {
    if (!scope || !scopeKey) return;
    let active = true;
    let nextSnapshot = 0;
    let appliedSnapshot = 0;
    const clock = createClockObserver();
    const observeClock = (time: string) => {
      const local = Date.now();
      const offset = clock.observe(time, local);
      if (offset === null) return;
      offsetRef.current = offset;
      setNowMs(local + offset);
    };
    let subscriptionGeneration = 0;
    let subscriptionPending = false;
    let subscriptionReady = false;
    let authFailed = false;
    let denied = false;
    // The ordering rules (removals, tombstones, snapshot checkpoints) live in LiveBusView, which is tested directly.
    const view = new LiveBusView((b) => scope.kind !== 'route' || b.routeId === scope.routeId);
    const connection: LiveChannel = isDemoTransportActive() ? demoLiveChannel : scope.kind === 'platformFleet' ? platformConnection : liveConnection;
    const update = (patch: Partial<Omit<ScopedFleet, 'key'>>) => {
      if (!active) return;
      setFleet(previous => ({ ...(previous?.key === scopeKey ? previous : emptyFleet), ...patch, key: scopeKey }));
    };
    const show = (changed: boolean) => {
      if (!active || authFailed || !changed) return;
      if (scope.kind === 'route') scope.routeCache?.set(scope.routeId, view.state());
      update({ buses: view.state() });
    };

    const fetchSnapshot = async (controller: AbortController): Promise<Snapshot> => {
      if (scope.kind === 'route') {
        const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', `/api/routes/${scope.routeId}/live`, undefined, controller.signal);
        return { buses: r.buses, serverTime: r.serverTime };
      }
      const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', scope.kind === 'platformFleet' ? '/api/super-admin/fleet' : '/api/admin/fleet', undefined, controller.signal);
      return { buses: r.buses, serverTime: r.serverTime };
    };

    const applySnapshot = (incoming: BusLive[], serverTime: string, checkpoint: number, requestId: number) => {
      if (!active || authFailed || requestId < appliedSnapshot) return;
      appliedSnapshot = requestId;
      lastSnapshot = performance.now();
      denied = false;
      observeClock(serverTime);
      const changed = view.snapshot(incoming, checkpoint);
      // Even an empty first snapshot must replace any previous session-local view.
      show(changed || scope.kind === 'route' && Boolean(scope.routeCache));
      update({ loaded: true, error: null });
    };

    // A denial supersedes older reads, including the REST request racing the
    // initial socket join. Ignore pushes until a fresh authorized snapshot.
    const denyScope = (requestId: number, message: string) => {
      if (requestId < appliedSnapshot) return;
      appliedSnapshot = requestId;
      denied = true;
      if (scope.kind === 'route') scope.routeCache?.delete(scope.routeId);
      subscriptionReady = false;
      view.snapshot([], view.checkpoint());
      update({ buses: {}, error: message, connected: false });
    };

    const subscriber: Subscriber = {
      room: scopeKey,
      subscribe: () => {
        if (authFailed || denied || subscriptionPending || subscriptionReady || !connection.isConnected()) return;
        subscriptionPending = true;
        const generation = subscriptionGeneration;
        const event = scope.kind === 'route' ? 'route:subscribe' : scope.kind === 'platformFleet' ? 'platform:fleet:subscribe' : 'fleet:subscribe';
        const payload = scope.kind === 'route' ? { routeId: scope.routeId } : {};
        const checkpoint = view.checkpoint();
        const requestId = ++nextSnapshot;
        connection.emitLiveSubscription(scopeKey, event, payload, (ack) => {
          if (!active || authFailed || generation !== subscriptionGeneration) return;
          subscriptionPending = false;
          if (ack?.ok && ack.buses && ack.serverTime && connection.isConnected()) {
            if (denied && requestId < appliedSnapshot) return;
            subscriptionReady = true;
            update({ connected: true });
            applySnapshot(ack.buses, ack.serverTime, checkpoint, requestId);
          } else if (ack?.error && requestId >= appliedSnapshot) {
            if (ack.error.code === 'FORBIDDEN' || ack.error.code === 'NOT_FOUND') denyScope(requestId, ack.error.message);
            else update({ error: ack.error.message });
          }
        });
      },
      onUpdate: (b) => {
        if (denied || authFailed || !active || !view.update(b)) return;
        if (connection !== demoLiveChannel) observeClock(b.serverTime);
        show(true);
      },
      onFleetInvalidated: scope.kind === 'platformFleet' ? () => load() : undefined,
      onRouteReleased: () => {
        // The server has left the room. Invalidate both the previous socket
        // acknowledgement and any HTTP snapshot already in flight.
        subscriptionGeneration += 1;
        subscriptionPending = false;
        denyScope(++nextSnapshot, 'Your route assignment has changed.');
      },
      // Archive/restore can remove or add a bus without a bus:update payload.
      // Refetch the college admin fleet using the existing tenant-scoped transport signal.
      onOperation: (change) => {
        if (scope.kind !== 'platformFleet' && change === 'transport') load();
      },
      onRemove: (busId, routeId, version) => {
        if (scope.kind !== 'route' || routeId !== scope.routeId) return;
        show(view.remove(busId, version));
      },
      onConnection: (isConnected) => {
        if (!active) return;
        if (isConnected) {
          update({ transportConnected: true });
          return;
        }
        subscriptionGeneration += 1;
        subscriptionPending = false;
        subscriptionReady = false;
        update({ connected: false, transportConnected: false });
      },
      onAuthError: (message) => {
        if (!active) return;
        authFailed = true;
        if (scope.kind === 'route') scope.routeCache?.clear();
        update({ buses: {}, connected: false, transportConnected: false, error: message });
      }
    };

    // Join first when the shared transport is already open. Otherwise
    // race the cold socket handshake with one cancellable initial read.
    let reading: AbortController | undefined;
    let trailing: ReturnType<typeof setTimeout> | undefined;
    let started = 0;
    let lastSnapshot = 0;
    const load = (polling = false) => {
      if (!active || authFailed) return;
      if (reading) {
        if (connection === demoLiveChannel || trailing !== undefined) return;
        const elapsed = performance.now() - started;
        if (polling && elapsed < 18_000) return;
        // A real invalidation supersedes an older snapshot. Coalesce bursts
        // and bound the wait, even when a backend fetch has stalled.
        trailing = setTimeout(() => {
          trailing = undefined;
          reading?.abort();
          reading = undefined;
          load();
        }, Math.max(100, 1800 - elapsed));
        return;
      }
      clearTimeout(trailing);
      trailing = undefined;
      const request = new AbortController();
      reading = request;
      started = performance.now();
      const checkpoint = view.checkpoint();
      const requestId = ++nextSnapshot;
      fetchSnapshot(request)
        .then(s => {
          if (!request.signal.aborted) applySnapshot(s.buses, s.serverTime, checkpoint, requestId);
        })
        .catch((e: Error) => {
          if (request.signal.aborted || !active || authFailed || requestId < appliedSnapshot) return;
          if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
            denyScope(requestId, e.message);
          } else if (!polling || !subscriptionReady) {
            // Restore only after a transport failure, never after denial, a live update or
            // an authorized empty snapshot. The disconnected projection strips all ETAs.
            if (scope.kind === 'route' && !appliedSnapshot && !subscriptionReady && !view.checkpoint() && isNetworkError(e)) {
              const cached = scope.routeCache?.get(scope.routeId);
              if (cached && view.snapshot(Object.values(cached), 0)) {
                update({ buses: view.state(), loaded: true, connected: false });
              }
            }
            update({ error: e.message });
          }
        })
        .finally(() => {
          if (reading === request) reading = undefined;
        });
    };
    if (!connection.isConnected() || connection === demoLiveChannel) load();
    connection.add(subscriber);
    const fallback = setTimeout(() => {
      if (!subscriptionReady && !reading && !appliedSnapshot) load();
    }, LIVE_ACK_TIMEOUT_MS);

    const poll = setInterval(() => {
      if (authFailed || denied || !navigator.onLine || document.hidden) return;
      if (subscriptionReady) {
        if (scope.kind !== 'platformFleet' || performance.now() - lastSnapshot < 60_000) return;
      } else subscriber.subscribe();
      load(true);
    }, POLL_MS);

    const resume = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      setNowMs(Date.now() + offsetRef.current);
      if (authFailed || denied) return;
      if (!subscriptionReady) subscriber.subscribe();
      load(true);
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);

    return () => {
      active = false;
      clearTimeout(fallback);
      clearTimeout(trailing);
      reading?.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      clearInterval(poll);
      connection.remove(subscriber);
      offsetRef.current = 0;
      setFleet(previous => previous?.key === scopeKey ? undefined : previous);
    };
    // scopeKey captures the scope identity. The scope object is read once per key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const forecastCacheRef = useRef<Map<number, { source: BusLive; status: TrackingStatus; projected: BusLive }>>(new Map());
  const prevProjectedRef = useRef<BusLive[]>([]);
  const hideDisabled = scope?.kind === 'route' && scope.hideDisabled;
  const visible = useMemo(() => Object.values(buses)
    .filter(bus => !hideDisabled || bus.busStatus !== 'disabled')
    .sort((a, b) => a.busCode.localeCompare(b.busCode)), [buses, hideDisabled]);
  const statusById = useMemo(() => {
    const map = new Map<number, TrackingStatus>();
    for (const bus of visible) {
      map.set(bus.busId, computeTrackingStatus({
        tripActive: bus.tripActive,
        viewerConnected: connected,
        lastAcceptedAtMs: bus.position ? Date.parse(bus.position.receivedAt) : null,
        lastCapturedAtMs: bus.position ? Date.parse(bus.position.recordedAt) : undefined,
        accuracyM: bus.position?.accuracyM ?? null,
        nowMs,
        thresholds
      }));
    }
    return map;
  }, [visible, connected, nowMs, thresholds]);
  const projected = useMemo(() => {
    const prevCache = forecastCacheRef.current;
    const nextCache = new Map<number, { source: BusLive; status: TrackingStatus; projected: BusLive }>();
    const next = visible.map((bus) => {
      const status = statusById.get(bus.busId)!;
      const candidate = currentForecast(bus, status, nowMs);
      const cached = prevCache.get(bus.busId);
      const value = cached && cached.source === bus && cached.status === status && sameForecastState(cached.projected, candidate)
        ? cached.projected
        : candidate;
      nextCache.set(bus.busId, { source: bus, status, projected: value });
      return value;
    });
    forecastCacheRef.current = nextCache;
    const prev = prevProjectedRef.current;
    if (prev.length === next.length && next.every((bus, i) => bus === prev[i])) return prev;
    prevProjectedRef.current = next;
    return next;
  }, [visible, statusById, nowMs]);
  const statusOf = useCallback((b: BusLive): TrackingStatus => {
    const cached = forecastCacheRef.current.get(b.busId);
    if (cached && (cached.source === b || cached.projected === b)) return cached.status;
    return computeTrackingStatus({
      tripActive: b.tripActive,
      viewerConnected: connected,
      lastAcceptedAtMs: b.position ? Date.parse(b.position.receivedAt) : null,
      lastCapturedAtMs: b.position ? Date.parse(b.position.recordedAt) : undefined,
      accuracyM: b.position?.accuracyM ?? null,
      nowMs,
      thresholds
    });
  }, [connected, nowMs, thresholds]);
  return { buses: projected, connected, network, transportConnected, loaded, error, statusOf, nowMs };
}


/** Trips starting/ending are existing tenant-scoped transport signals. Re-read the student's
 * authorized fleet, without subscribing to other routes' positions or changing polling cadence. */
export function listenForFleetInvalidation(onInvalidated: () => void): () => void {
  const subscriber: Subscriber = {
    subscribe: () => undefined,
    onUpdate: () => undefined,
    onConnection: () => undefined,
    onAuthError: () => undefined,
    onFleetInvalidated: onInvalidated,
    onOperation: change => { if (change === 'transport') onInvalidated(); }
  };
  liveConnection.add(subscriber);
  return () => liveConnection.remove(subscriber);
}

/**
 * Keeps the shared connection open for a signed-in driver who has no bus. The socket only opens while a
 * subscriber exists, so without this an assignment made while the page is open would never reach the
 * driver's own room. The subscriber requests no route and ignores bus updates.
 */
export function useAssignmentEvents(): void {
  useEffect(() => {
    // A release/assignment may have occurred during a disconnect or between the initial HTTP read
    // and the socket handshake. Refresh the authoritative driver snapshot on every connection.
    const refresh = () => window.dispatchEvent(new Event(ASSIGNMENT_CHANGED_EVENT));
    const subscriber: Subscriber = {
      subscribe: refresh,
      onUpdate: () => undefined,
      onConnection: () => undefined,
      onAuthError: () => undefined
    };
    liveConnection.add(subscriber);
    const poll = setInterval(() => { if (!isDemoTransportActive() && !liveConnection.isConnected() && navigator.onLine) refresh(); }, POLL_MS);
    return () => { clearInterval(poll); liveConnection.remove(subscriber); };
  }, []);
}

export function useChatUpdates(tripId: number, reload: () => void) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let active = true;
    let joined = false;
    const room = `chat:${tripId}`;
    const subscriber: Subscriber = {
      room,
      subscribe: () => liveConnection.emitLiveSubscription(room, 'chat:subscribe', { tripId }, (ack) => {
        if (!active) return;
        joined = ack?.ok === true;
        setConnected(joined);
        if (joined) reload();
      }),
      onChatChange: (changed) => { if (changed === tripId) reload(); },
      onUpdate: () => undefined,
      onConnection: (up) => { if (!up) { joined = false; setConnected(false); } },
      onAuthError: () => { joined = false; setConnected(false); }
    };
    liveConnection.add(subscriber);
    const poll = setInterval(() => {
      if (!navigator.onLine || document.visibilityState !== 'visible') return;
      if (!joined) {
        if (liveConnection.isConnected()) subscriber.subscribe();
        reload();
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(poll);
      liveConnection.remove(subscriber);
    };
  }, [tripId, reload]);
  return connected;
}

/** Observes invalidations over the existing scoped connection. This carries no records. */
export function useOperationUpdates(change: OperationChange | 'all', reload: () => void, platform = false) {
  useEffect(() => {
    const connection = platform ? platformConnection : liveConnection;
    let active = true;
    const subscriber: Subscriber = {
      room: platform ? 'platformOperations' : undefined,
      subscribe() {
        if (platform) connection.emitLiveSubscription('platformOperations', 'platform:operations:subscribe', {}, (ack) => {
          if (active && ack?.ok) reload();
        });
        else reload();
      },
      onOperation(kind) { if (change === 'all' || change === kind) reload(); },
      onUpdate: () => undefined,
      onConnection: () => undefined,
      onAuthError: () => undefined
    };
    connection.add(subscriber);
    return () => { active = false; connection.remove(subscriber); };
  }, [change, reload, platform]);
}
