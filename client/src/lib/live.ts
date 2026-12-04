import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { computeTrackingStatus, type BusLive, type FreshnessThresholds, type TrackingStatus } from '@campusbus/shared';
import { api, ApiError, SOCKET_URL } from './api';
import { useThresholds } from './config';

export type LiveScope = { kind: 'route'; routeId: number } | { kind: 'fleet' };

interface Snapshot {
  buses: BusLive[];
  serverTime: string;
}

const POLL_MS = 10_000;

/**
 * Live bus state for a route or the whole fleet.
 * 1. Loads a REST snapshot for the first paint.
 * 2. Subscribes over Socket.IO, and the subscribe acknowledgement carries a fresh snapshot.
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

  const merge = useCallback((incoming: BusLive[], serverTime: string) => {
    const parsed = Date.parse(serverTime);
    if (Number.isFinite(parsed)) offsetRef.current = parsed - Date.now();
    setBuses((prev) => {
      const next = { ...prev };
      for (const b of incoming) {
        const current = next[b.busId];
        if (!current || b.version >= current.version) next[b.busId] = b;
      }
      return next;
    });
    setLoaded(true);
    setError(null);
  }, []);

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now() + offsetRef.current), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fetchSnapshot = async (): Promise<Snapshot> => {
      if (scope.kind === 'route') {
        const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', `/api/routes/${scope.routeId}/live`);
        return { buses: r.buses, serverTime: r.serverTime };
      }
      const r = await api<{ buses: BusLive[]; serverTime: string }>('GET', '/api/admin/fleet');
      return { buses: r.buses, serverTime: r.serverTime };
    };

    fetchSnapshot()
      .then((s) => !cancelled && merge(s.buses, s.serverTime))
      .catch((e: Error) => !cancelled && setError(e.message));

    // Each attempt exchanges the same-origin session for a fresh one-use ticket.
    const socket: Socket = io(SOCKET_URL, {
      path: '/socket.io', transports: ['websocket'], autoConnect: false, reconnection: false, timeout: 10_000
    });
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 800;

    function reconnect() {
      if (cancelled || retry) return;
      retry = setTimeout(() => {
        retry = undefined;
        void connect();
      }, delay);
      delay = Math.min(delay * 2, 20_000);
    }

    async function connect() {
      try {
        const { ticket } = await api<{ ticket: string }>('POST', '/api/auth/socket-ticket');
        if (cancelled) return;
        socket.auth = { ticket };
        socket.connect();
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setBuses({});
          setError(err.message);
          return;
        }
        reconnect();
      }
    }
    const subscribe = () => {
      const event = scope.kind === 'route' ? 'route:subscribe' : 'fleet:subscribe';
      const payload = scope.kind === 'route' ? { routeId: scope.routeId } : {};
      socket.emit(event, payload, (ack: { ok: boolean; buses?: BusLive[]; serverTime?: string; error?: { message: string } }) => {
        if (cancelled) return;
        if (ack.ok && ack.buses && ack.serverTime) merge(ack.buses, ack.serverTime);
        else if (ack.error) setError(ack.error.message);
      });
    };
    socket.on('connect', () => {
      socket.auth = {};
      delay = 800;
      setConnected(true);
      subscribe();
    });
    const disconnected = () => {
      socket.auth = {};
      setConnected(false);
      reconnect();
    };
    socket.on('disconnect', disconnected);
    socket.on('connect_error', disconnected);
    void connect();
    socket.on('bus:update', (b: BusLive) => {
      if (scope.kind === 'route' && b.routeId !== scope.routeId) return;
      merge([b], b.serverTime);
    });

    const poll = setInterval(() => {
      if (socket.connected) return;
      fetchSnapshot()
        .then((s) => !cancelled && merge(s.buses, s.serverTime))
        .catch(() => undefined);
    }, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(poll);
      clearTimeout(retry);
      socket.close();
      setConnected(false);
      setBuses({});
      setLoaded(false);
    };
    // scopeKey captures the scope identity; merge is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, merge]);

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
