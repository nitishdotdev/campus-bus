import { currentForecast } from './currentForecast';
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { computeTrackingStatus, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api } from './api';
import { listenForFleetInvalidation, useOperationUpdates } from './live';
import { useThresholds } from './config';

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
      .map((schedule) => ({ route, schedule, offset, weekday })));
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
  bus: { tripActive: boolean; etaToNextStopS: number | null; etaUncertaintyS: number | null },
  status: TrackingStatus
): string {
  if (!bus.tripActive) return 'Available when a trip starts';
  if (status !== 'LIVE' && status !== 'DEGRADED') return 'Not available: location is not current';
  return bus.etaToNextStopS === null ? 'Unavailable' : formatEtaMinutes(bus.etaToNextStopS, bus.etaUncertaintyS) + ' · Low confidence';
}

export function formatEtaMinutes(etaS: number | null, uncertaintyS: number | null): string {
  if (etaS === null) return 'Unavailable';
  const minutes = Math.max(1, Math.round(etaS / 60));
  const spread = Math.max(1, Math.round((uncertaintyS ?? 0) / 60));
  return `About ${minutes} min (±${spread} min)`;
}

/** Refresh the signed-in student’s route catalog alongside live bus data. */
export function useRoutes() {
  const [state, setState] = useState<{ routes: RouteDto[] | null; error: string | null }>({ routes: null, error: null });
  const [update, setUpdate] = useState(0);
  const refresh = useCallback(() => setUpdate((n) => n + 1), []);
  useOperationUpdates('transport', refresh);
  useEffect(() => {
    let cancelled = false;
    const load = () => api<{ routes: RouteDto[] }>('GET', '/api/routes')
      .then((r) => !cancelled && setState({ routes: r.routes, error: null }))
      .catch((e: Error) => !cancelled && setState((current) => ({ ...current, error: e.message })));
    void load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [update]);
  return state;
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
    const timer = setInterval(load, 60_000);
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
    const timer = setInterval(() => void load(), 20_000);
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
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now() + serverOffset.current), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let issued = 0;
    let applied = 0;
    const load = () => {
      const id = ++issued;
      // Fleet invalidations and the regular poll can overlap. A late earlier success must
      // never turn a newer failure into a "live" fleet (or resurrect a removed bus).
      const current = () => !controller.signal.aborted && id >= applied;
      return api<{ buses: BusLive[]; serverTime: string }>('GET', '/api/buses', undefined, controller.signal)
        .then((result) => {
          if (!current()) return;
          applied = id;
          const serverTime = Date.parse(result.serverTime);
          if (Number.isFinite(serverTime)) {
            serverOffset.current = serverTime - Date.now();
            setNowMs(serverTime);
          }
          setSnapshot({ buses: result.buses, ok: true, loaded: true, error: null });
        })
        .catch((e: Error) => {
          if (!current()) return;
          applied = id;
          setSnapshot((prev) => ({ ...prev, ok: false, loaded: true, error: e.message }));
        });
    };
    void load();
    // The server signals fleet changes (assignments, bus or route changes). Refetch at once; polling stays as recovery.
    const stopListening = listenForFleetInvalidation(() => void load());
    const poll = setInterval(load, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(poll);
      stopListening();
    };
  }, []);

  const buses: FleetBus[] = useMemo(() => {
    const names = new Map((routes ?? []).map((r) => [r.id, r.name]));
    return snapshot.buses
      .map((b) => ({
        ...b,
        routeName: b.routeId !== null ? names.get(b.routeId) ?? b.routeCode ?? 'Unassigned' : 'Unassigned',
        status: computeTrackingStatus({
          tripActive: b.tripActive,
          viewerConnected: snapshot.ok,
          lastAcceptedAtMs: b.position ? Date.parse(b.position.receivedAt) : null,
          accuracyM: b.position?.accuracyM ?? null,
          nowMs,
          thresholds
        })
      }))
      .map(bus => currentForecast(bus, bus.status, nowMs))
      .sort((a, b) => a.busCode.localeCompare(b.busCode));
  }, [snapshot, routes, nowMs, thresholds]);

  return { buses, loaded: snapshot.loaded, ok: snapshot.ok, error: snapshot.error };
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
