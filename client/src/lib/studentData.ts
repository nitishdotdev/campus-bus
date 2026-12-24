import { arrivalLabel, currentForecast } from './currentForecast';
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { computeTrackingStatus, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api, ApiError, isDemoTransportActive } from './api';
import { createClockObserver, listenForFleetInvalidation, sameForecastState, useOperationUpdates } from './live';
import { useThresholds } from './config';
import { createStudentFleetRefresh } from './studentFleetRefresh';

/** Route shape returned by GET /api/routes (students only receive active routes). */
export interface RouteStop {
  id: number;
  position: number;
  name: string;
  lat: number;
  lng: number;
}

export interface RouteSchedule {
  id: number;
  departureTime: string;
  arrivalTime: string | null;
  direction: string | null;
  /** ISO weekdays: 1 = Monday ... 7 = Sunday. */
  days: number[];
}

export interface RouteDto {
  id: number;
  code: string;
  name: string;
  status: 'active' | 'disabled';
  stops: RouteStop[];
  schedules: RouteSchedule[];
}

export interface BoardingPreference {
  preference: { routeId: number; stopId: number | null } | null;
}

export interface AnnouncementDto {
  id: number;
  title: string;
  body: string;
  severity: 'info' | 'alert';
  createdAt: string;
}

/** A bus in the student's accessible fleet, with its tracking status for display. */
export interface FleetBus extends BusLive {
  routeName: string;
  status: TrackingStatus;
}

export const ISO_DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const POLL_MS = 10_000;

/** ISO weekday (1 = Monday) for an instant, evaluated in the campus timezone. */
export function kolkataIsoWeekday(epochMs: number): number {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date(epochMs));
  const index = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(short);
  return index + 1;
}

export function nextDeparture(routes: RouteDto[], nowMs = Date.now(), excluded?: (scheduleId: number, date: string) => boolean) {
  const today = kolkataIsoWeekday(nowMs);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(nowMs);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
  for (let offset = 0; offset < 8; offset++) {
    const weekday = (today - 1 + offset) % 7 + 1;
    const serviceDate = date.format(nowMs + offset * 86_400_000);
    const options = routes.flatMap((route) => route.schedules
      .filter((schedule) => schedule.days.includes(weekday)
        && (offset > 0 || schedule.departureTime >= time) && !excluded?.(schedule.id, serviceDate))
      .map((schedule) => ({ route, schedule, offset, weekday, serviceDate })));
    const [first] = options.sort((a, b) => a.schedule.departureTime.localeCompare(b.schedule.departureTime));
    if (first) return first;
  }
  return undefined;
}

export function daysLabel(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Every day';
  if (sorted.join(',') === '1,2,3,4,5') return 'Mon–Fri';
  if (sorted.join(',') === '6,7') return 'Sat–Sun';
  return sorted.map((d) => ISO_DAY_SHORT[d - 1]).join(', ');
}

/**
 * The ETA a student sees. A time estimate is only meaningful while the bus's position is current,
 * so a stale or offline position shows that the estimate is unavailable instead of a number.
 */
export function etaLabel(
  bus: { tripActive: boolean; etaToNextStopS: number | null; etaUncertaintyS: number | null; forecast?: { confidence: 'low' | 'medium' } | null },
  status: TrackingStatus
): string {
  if (!bus.tripActive) return 'Available when a trip starts';
  if (status !== 'LIVE' && status !== 'DEGRADED') return 'Not available: location is not current';
  return arrivalLabel(bus.etaToNextStopS, bus.etaUncertaintyS, bus.forecast?.confidence);
}

/** Refresh the signed-in student’s route catalog alongside live bus data. */
export function useRoutes() {
  const [state, setState] = useState<{ routes: RouteDto[] | null; error: string | null; synced: number | null }>({
    routes: null, error: null, synced: null
  });
  const [offline, setOffline] = useState(() => !navigator.onLine && !isDemoTransportActive());
  const [update, setUpdate] = useState(0);
  const refresh = useCallback(() => setUpdate((n) => n + 1), []);
  useOperationUpdates('transport', refresh);
  useEffect(() => {
    let cancelled = false;
    let request = 0;
    let applied = 0;
    const load = () => {
      const id = ++request;
      return api<{ routes: RouteDto[] }>('GET', '/api/routes')
        .then((r) => {
          if (!cancelled && id > applied) {
            applied = id;
            setOffline(!navigator.onLine && !isDemoTransportActive());
            setState({ routes: r.routes, error: null, synced: Date.now() });
          }
        })
        .catch((e: Error) => {
          if (cancelled || id <= applied) return;
          applied = id;
          if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
            setState({ routes: null, error: e.message, synced: null });
          } else setState(current => ({ ...current, error: e.message }));
        });
    };
    const disconnected = () => { if (!isDemoTransportActive()) setOffline(true); };
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', load);
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void load();
    }, 30_000);
    return () => {
      cancelled = true;
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', load);
      clearInterval(timer);
    };
  }, [update]);
  return { ...state, cachedAt: offline || state.error ? state.synced : null };
}

/** Published announcements. Refreshed every minute so the bell and panels stay current. */
export function useAnnouncements() {
  const [state, setState] = useState<{ items: AnnouncementDto[] | null; error: string | null }>({ items: null, error: null });
  const [update, setUpdate] = useState(0);
  const refresh = useCallback(() => setUpdate((n) => n + 1), []);
  useOperationUpdates('announcements', refresh);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api<{ items: AnnouncementDto[] }>('GET', '/api/announcements')
        .then((r) => !cancelled && setState({ items: r.items, error: null }))
        .catch((e: Error) => !cancelled && setState((prev) => ({ items: prev.items, error: e.message })));
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void load();
    }, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [update]);
  return state;
}

export function useReadAnnouncements(userId: number | undefined) {
  const [state, setState] = useState<{ userId?: number; ids: number[]; error: string | null }>({ ids: [], error: null });

  useEffect(() => {
    if (userId === undefined) return;
    let active = true;
    const load = async () => {
      try {
        const { ids } = await api<{ ids: number[] }>('GET', '/api/announcement-reads');
        if (active) setState({ userId, ids, error: null });
      } catch (error) {
        if (active) setState((previous) => ({ userId, ids: previous.userId === userId ? previous.ids : [],
          error: error instanceof Error ? error.message : 'Could not refresh read status.' }));
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) void load();
    }, 20_000);
    return () => { active = false; clearInterval(timer); };
  }, [userId]);

  const markRead = useCallback((ids: number[]) => {
    if (userId === undefined || !ids.length) return;
    void api('PUT', '/api/announcement-reads', { ids }).then(() => setState((previous) => (
      { userId, ids: [...new Set([...(previous.userId === userId ? previous.ids : []), ...ids])], error: null }
    ))).catch((error: Error) => setState((previous) => ({
      userId, ids: previous.userId === userId ? previous.ids : [], error: error.message
    })));
  }, [userId]);

  return { readIds: useMemo(() => new Set(state.userId === userId ? state.ids : []), [state.ids, state.userId, userId]),
    markRead, readError: state.userId === userId ? state.error : null };
}

/**
 * Buses on every route the student can access, from REST snapshots polled every 10 s.
 * A bus is "viewer connected" only while the last poll succeeded, so a failed poll shows
 * the last known positions as stale or offline rather than as live.
 */
export function useAccessibleFleet(routes: RouteDto[] | null) {
  const thresholds = useThresholds();
  const [snapshot, setSnapshot] = useState<{ buses: BusLive[]; ok: boolean; loaded: boolean; error: string | null }>({
    buses: [],
    ok: false,
    loaded: false,
    error: null
  });
  const serverOffset = useRef(0);
  const fleetCacheRef = useRef<Map<number, { source: BusLive; routeName: string; status: TrackingStatus; projected: FleetBus }>>(new Map());
  const prevBusesRef = useRef<FleetBus[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => {
      if (!document.hidden || isDemoTransportActive()) setNowMs(Date.now() + serverOffset.current);
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const clock = createClockObserver();
    const fleet = createStudentFleetRefresh(
      (signal) => api<{ buses: BusLive[]; serverTime: string }>('GET', '/api/buses', undefined, signal),
      (result) => {
        const local = Date.now();
        const offset = clock.observe(result.serverTime, local);
        if (offset !== null) {
          serverOffset.current = offset;
          setNowMs(local + offset);
        }
        setSnapshot({ buses: result.buses, ok: true, loaded: true, error: null });
      },
      (error) => setSnapshot((prev) => ({
        // A refresh loss may retain last-known data, but losing access may not.
        buses: error instanceof ApiError && [401, 403, 404].includes(error.status) ? [] : prev.buses,
        ok: false,
        loaded: true,
        error: error.message
      }))
    );
    fleet.refresh();
    // Coalesce assignment events without blocking the ordinary recovery poll.
    const stopListening = listenForFleetInvalidation(fleet.invalidate);
    const poll = setInterval(() => {
      if (isDemoTransportActive() || (document.visibilityState === 'visible' && navigator.onLine)) fleet.refresh();
    }, POLL_MS);
    const resume = () => {
      if (document.hidden || isDemoTransportActive()) return;
      setNowMs(Date.now() + serverOffset.current);
      if (navigator.onLine) fleet.refresh();
      else setSnapshot(prev => ({ ...prev, ok: false }));
    };
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
      document.removeEventListener('visibilitychange', resume);
      clearInterval(poll);
      stopListening();
      fleet.stop();
    };
  }, []);

  const buses: FleetBus[] = useMemo(() => {
    const names = new Map((routes ?? []).map((r) => [r.id, r.name]));
    const prevCache = fleetCacheRef.current;
    const nextCache = new Map<number, { source: BusLive; routeName: string; status: TrackingStatus; projected: FleetBus }>();
    const next = snapshot.buses
      .map((b) => {
        const routeName = b.routeId !== null ? names.get(b.routeId) ?? b.routeCode ?? 'Unassigned' : 'Unassigned';
        const status = computeTrackingStatus({
          tripActive: b.tripActive,
          viewerConnected: snapshot.ok,
          lastAcceptedAtMs: b.position ? Date.parse(b.position.receivedAt) : null,
          lastCapturedAtMs: b.position ? Date.parse(b.position.recordedAt) : undefined,
          accuracyM: b.position?.accuracyM ?? null,
          nowMs,
          thresholds
        });
        const candidate = currentForecast({ ...b, routeName, status }, status, nowMs);
        const cached = prevCache.get(b.busId);
        const value = cached && cached.source === b && cached.routeName === routeName && cached.status === status && sameForecastState(cached.projected, candidate)
          ? cached.projected
          : candidate;
        nextCache.set(b.busId, { source: b, routeName, status, projected: value });
        return value;
      })
      .sort((a, b) => a.busCode.localeCompare(b.busCode));
    fleetCacheRef.current = nextCache;
    const prev = prevBusesRef.current;
    if (prev.length === next.length && next.every((bus, i) => bus === prev[i])) return prev;
    prevBusesRef.current = next;
    return next;
  }, [snapshot, routes, nowMs, thresholds]);

  return { buses, nowMs, loaded: snapshot.loaded, ok: snapshot.ok, error: snapshot.error };
}

/**
 * True once the live connection has been up at least once. Lets pages report a lost connection
 * without warning while the first connection is still being established.
 */
export function useEverConnected(connected: boolean): boolean {
  const [ever, setEver] = useState(connected);
  useEffect(() => {
    if (connected) setEver(true);
  }, [connected]);
  return ever;
}
