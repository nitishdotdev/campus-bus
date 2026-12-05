import { useEffect, useMemo, useState, useCallback } from 'react';
import { computeTrackingStatus, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api } from './api';
import { useThresholds } from './config';

/** Route shape returned by GET /api/routes (students only receive active routes). */
export interface RouteStop {
  position: number;
  name: string;
  lat: number;
  lng: number;
}

export interface RouteSchedule {
  id: number;
  departureTime: string;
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

export function daysLabel(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return 'Every day';
  if (sorted.join(',') === '1,2,3,4,5') return 'Mon–Fri';
  if (sorted.join(',') === '6,7') return 'Sat–Sun';
  return sorted.map((d) => ISO_DAY_SHORT[d - 1]).join(', ');
}

export function formatEtaMinutes(etaS: number | null, uncertaintyS: number | null): string {
  if (etaS === null) return 'Unavailable';
  const minutes = Math.max(1, Math.round(etaS / 60));
  const spread = Math.max(1, Math.round((uncertaintyS ?? 0) / 60));
  return `About ${minutes} min (±${spread} min)`;
}

/** Route list for the signed-in student. Loaded once per dashboard session. */
export function useRoutes() {
  const [state, setState] = useState<{ routes: RouteDto[] | null; error: string | null }>({ routes: null, error: null });
  useEffect(() => {
    let cancelled = false;
    api<{ routes: RouteDto[] }>('GET', '/api/routes')
      .then((r) => !cancelled && setState({ routes: r.routes, error: null }))
      .catch((e: Error) => !cancelled && setState({ routes: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

/** Published announcements. Refreshed every minute so the bell and panels stay current. */
export function useAnnouncements() {
  const [state, setState] = useState<{ items: AnnouncementDto[] | null; error: string | null }>({ items: null, error: null });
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
  }, []);
  return state;
}

const readKey = (userId: number) => `campusbus:read-announcements:${userId}`;

function loadReadIds(userId: number): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(readKey(userId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((n): n is number => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

/**
 * Per-browser read state for announcements. The server does not record reads, so this is
 * stored locally per signed-in user; it is documented as a browser-level limitation.
 */
export function useReadAnnouncements(userId: number | undefined) {
  const [readIds, setReadIds] = useState<number[]>(() => (userId === undefined ? [] : loadReadIds(userId)));

  useEffect(() => {
    setReadIds(userId === undefined ? [] : loadReadIds(userId));
  }, [userId]);

  const markRead = useCallback(
    (ids: number[]) => {
      if (userId === undefined) return;
      setReadIds((prev) => {
        const next = [...new Set([...prev, ...ids])].slice(-500);
        try {
          localStorage.setItem(readKey(userId), JSON.stringify(next));
        } catch {
          // Read state stays for this page session when storage is unavailable.
        }
        return next;
      });
    },
    [userId]
  );

  return { readIds: useMemo(() => new Set(readIds), [readIds]), markRead };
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
  const [nowMs, setNowMs] = useState(() => Date.now());
  const routeKey = routes?.map((r) => r.id).join(',') ?? '';

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (routeKey === '') {
      // No routes means no buses; this is a genuine zero once the route list has arrived.
      setSnapshot({ buses: [], ok: true, loaded: routes !== null, error: null });
      return;
    }
    let cancelled = false;
    const ids = routeKey.split(',').map(Number);
    const load = () =>
      Promise.all(ids.map((id) => api<{ buses: BusLive[] }>('GET', `/api/routes/${id}/live`)))
        .then((results) => {
          if (!cancelled) setSnapshot({ buses: results.flatMap((r) => r.buses), ok: true, loaded: true, error: null });
        })
        .catch((e: Error) => {
          if (!cancelled) setSnapshot((prev) => ({ ...prev, ok: false, loaded: true, error: e.message }));
        });
    void load();
    const poll = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [routeKey, routes]);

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
