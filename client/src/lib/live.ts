import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { computeTrackingStatus, type BusLive, type FreshnessThresholds, type TrackingStatus } from '@campusbus/shared';
import { api, ApiError, SOCKET_URL } from './api';
import { useThresholds } from './config';
import { reconcileBuses } from './liveSnapshot';

export type LiveScope = { kind: 'route'; routeId: number } | { kind: 'fleet' };

interface Snapshot {
  buses: BusLive[];
  serverTime: string;
}

type AckPayload = { ok: boolean; buses?: BusLive[]; serverTime?: string; error?: { message: string } };

const POLL_MS = 10_000;
const RETRY_MIN_MS = 800;
const RETRY_MAX_MS = 20_000;
// A release waits this long before closing the socket, so a component that unmounts and mounts again
// in the same tick (React StrictMode in development) keeps the connection instead of issuing a ticket.
const RELEASE_GRACE_MS = 250;

/** One consumer of the shared connection: a mounted hook instance. */
interface Subscriber {
  subscribe: () => void;
  onUpdate: (bus: BusLive) => void;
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
  private socket: Socket | null = null;
  private subscribers = new Set<Subscriber>();
  private connected = false;
  private authenticating: Socket | null = null;
  private delay = RETRY_MIN_MS;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  isConnected(): boolean {
    return this.connected;
  }

  add(subscriber: Subscriber): void {
    this.subscribers.add(subscriber);
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    if (!this.socket) {
      this.open();
    } else if (this.connected) {
      subscriber.onConnection(true);
      subscriber.subscribe();
    }
  }

  remove(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
    if (this.subscribers.size === 0 && !this.releaseTimer) {
      this.releaseTimer = setTimeout(() => this.close(), RELEASE_GRACE_MS);
    }
  }

  emit(event: string, payload: unknown, ack: (response: AckPayload) => void): void {
    if (this.socket && this.connected) this.socket.emit(event, payload, ack);
  }

  private open(): void {
    const socket = io(SOCKET_URL, {
      path: '/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: 10_000
    });
    this.socket = socket;
    socket.on('connect', () => this.handleConnect(socket));
    socket.on('disconnect', () => this.handleDown(socket));
    socket.on('connect_error', () => this.handleDown(socket));
    socket.on('bus:update', (bus: BusLive) => {
      for (const subscriber of this.subscribers) subscriber.onUpdate(bus);
    });
    socket.on('chat:changed', (tripId: number) => {
      for (const subscriber of this.subscribers) subscriber.onChatChange?.(tripId);
    });
    void this.authenticateAndConnect();
  }

  private async authenticateAndConnect(): Promise<void> {
    const socket = this.socket;
    if (!socket || this.authenticating === socket) return;
    this.authenticating = socket;
    try {
      // Each attempt exchanges the same-origin session for a fresh one-use ticket.
      const { ticket } = await api<{ ticket: string }>('POST', '/api/auth/socket-ticket');
      if (this.socket !== socket) return;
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
      if (this.authenticating === socket) this.authenticating = null;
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
    for (const subscriber of this.subscribers) subscriber.onConnection(false);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.subscribers.size === 0 || this.retryTimer) return;
    const socket = this.socket;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.socket === socket && this.subscribers.size > 0 && !this.connected) void this.authenticateAndConnect();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private fail(message: string): void {
    this.teardown();
    for (const subscriber of this.subscribers) subscriber.onAuthError(message);
  }

  private close(): void {
    this.releaseTimer = undefined;
    this.teardown();
  }

  private teardown(): void {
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

/**
 * Live bus state for a route or the whole fleet.
 * 1. Loads a REST snapshot for the first paint.
 * 2. Joins the shared Socket.IO connection, and the subscribe acknowledgement carries a fresh snapshot.
 * 3. Merges updates by per-bus version, so a late or replayed message never overwrites newer state.
 * 4. Falls back to polling the snapshot while the socket is down.
 * Freshness is computed on the server's clock (offset learned from serverTime).
 */
export function useLiveBuses(scope: LiveScope, thresholdsOverride?: FreshnessThresholds) {
  const configured = useThresholds();
  const thresholds = thresholdsOverride ?? configured;
  const [buses, setBuses] = useState<Record<number, BusLive>>({});
  const [connected, setConnected] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const offsetRef = useRef(0);
  const scopeKey = scope.kind === 'route' ? `route:${scope.routeId}` : 'fleet';

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now() + offsetRef.current), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let sequence = 0;
    let lastSnapshot = 0;
    const lastUpdate = new Map<number, number>();
    const syncTime = (serverTime: string) => {
      const parsed = Date.parse(serverTime);
      if (Number.isFinite(parsed)) offsetRef.current = parsed - Date.now();
    };
    const applySnapshot = (snapshot: Snapshot, started: number) => {
      if (!active || started < lastSnapshot) return;
      lastSnapshot = started;
      const keep = new Set<number>();
      for (const [id, at] of lastUpdate) {
        if (at > started) keep.add(id);
        else lastUpdate.delete(id);
      }
      setBuses((previous) => reconcileBuses(previous, snapshot.buses, keep));
      syncTime(snapshot.serverTime);
      setLoaded(true);
      setError(null);
    };
    let reading = false;
    const fetchSnapshot = async (): Promise<Snapshot> => {
      if (scope.kind === 'route') {
        const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', `/api/routes/${scope.routeId}/live`, undefined, controller.signal);
        return { buses: r.buses, serverTime: r.serverTime };
      }
      const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', '/api/admin/fleet', undefined, controller.signal);
      return { buses: r.buses, serverTime: r.serverTime };
    };

    const read = async () => {
      if (reading) return;
      reading = true;
      const started = ++sequence;
      try { applySnapshot(await fetchSnapshot(), started); }
      catch (failure) {
        if (active && started >= lastSnapshot) setError(failure instanceof Error ? failure.message : 'Live details could not be refreshed.');
      } finally { reading = false; }
    };

    const subscriber: Subscriber = {
      subscribe: () => {
        const started = ++sequence;
        const event = scope.kind === 'route' ? 'route:subscribe' : 'fleet:subscribe';
        const payload = scope.kind === 'route' ? { routeId: scope.routeId } : {};
        liveConnection.emit(event, payload, (ack) => {
          if (!active || started < lastSnapshot) return;
          if (ack.ok && ack.buses && ack.serverTime) applySnapshot({ buses: ack.buses, serverTime: ack.serverTime }, started);
          else if (ack.error) setError(ack.error.message);
        });
      },
      onUpdate: (b) => {
        if (!active) return;
        if (scope.kind === 'route' && b.routeId !== scope.routeId) return;
        lastUpdate.set(b.busId, ++sequence);
        setBuses((previous) => reconcileBuses(previous, [b]));
        syncTime(b.serverTime);
      },
      onConnection: (isConnected) => {
        if (active) setConnected(isConnected);
      },
      onAuthError: (message) => {
        if (!active) return;
        setBuses({});
        setConnected(false);
        setError(message);
      }
    };

    void read();
    liveConnection.add(subscriber);

    const poll = setInterval(() => {
      if (liveConnection.isConnected()) return;
      void read();
    }, POLL_MS);

    return () => {
      active = false;
      controller.abort();
      clearInterval(poll);
      if (scope.kind === 'route') liveConnection.emit('route:unsubscribe', { routeId: scope.routeId }, () => undefined);
      liveConnection.remove(subscriber);
      setConnected(false);
      setBuses({});
      setLoaded(false);
      setError(null);
    };
    // scopeKey captures the complete scope identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const statusOf = (b: BusLive): TrackingStatus =>
    computeTrackingStatus({
      tripActive: b.tripActive,
      viewerConnected: connected,
      lastAcceptedAtMs: b.position ? Date.parse(b.position.receivedAt) : null,
      accuracyM: b.position?.accuracyM ?? null,
      nowMs,
      thresholds
    });

  return { buses: Object.values(buses).sort((a, b) => a.busCode.localeCompare(b.busCode)), connected, loaded, error, statusOf, nowMs };
}


export function useChatUpdates(tripId: number, reload: () => void) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let active = true;
    let subscribed = false;
    const subscriber: Subscriber = {
      subscribe: () => liveConnection.emit('chat:subscribe', { tripId }, (ack) => {
        if (!active) return;
        subscribed = ack.ok;
        setConnected(subscribed);
        if (subscribed) reload();
      }),
      onChatChange: (changed) => { if (changed === tripId) reload(); },
      onUpdate: () => undefined,
      onConnection: (up) => { if (!up) { subscribed = false; setConnected(false); } },
      onAuthError: () => { subscribed = false; setConnected(false); }
    };
    liveConnection.add(subscriber);
    const poll = setInterval(() => { if (!subscribed) reload(); }, POLL_MS);
    return () => {
      active = false;
      clearInterval(poll);
      liveConnection.emit('chat:unsubscribe', { tripId }, () => undefined);
      liveConnection.remove(subscriber);
    };
  }, [tripId, reload]);
  return connected;
}
