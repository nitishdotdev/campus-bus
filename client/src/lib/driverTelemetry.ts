import { useEffect, useRef, useState } from 'react';
import { isValidLatLng, type TelemetrySource } from '@campusbus/shared';
import { ApiError, api, isDemoTransportActive, isNetworkError } from './api';
import { readSignal, releaseReadSignal } from './requestTimeout';
import { useDriverGpsOwner } from './driverGpsOwner';
import { driverCadence, driverPowerBudget } from './driverCadence';
import { demoFixFor } from '../demo/adapter';
import { fromPosition, simulatedPath, type Fix, type GpsPermission } from './gps';

export interface TelemetryTrip {
  id: number;
  source: TelemetrySource;
  lastSeq: number | null;
}

export interface TelemetryStop {
  lat: number;
  lng: number;
}

export type TelemetryConnection = 'idle' | 'sending' | 'retrying' | 'offline';
export type GpsFault = 'denied' | 'unavailable' | 'timeout';

export interface TelemetryState {
  standby: boolean;
  cadence: string | null;
  confirmedStopIndex: number | null;
  permission: GpsPermission;
  fix: Fix | null;
  /** Seconds since the device reported the last fix; null before the first fix. */
  fixAgeS: number | null;
  fixStale: boolean;
  gpsFault: GpsFault | null;
  connection: TelemetryConnection;
  online: boolean;
  /** Seconds since the server last accepted a sample; null before the first success. */
  lastSuccessAgeS: number | null;
  notice: string | null;
  retryGps: () => void;
}

const MAX_RETRIES = 3;
/** A fix older than this is shown as possibly stale. The server applies its own freshness rules. */
const FIX_STALE_S = 30;

/**
 * Shares location for the active trip, once, for the whole driver session.
 * Production trips use the browser's watchPosition; simulated trips (development only)
 * replay a route. Every sample carries a sequence number; retries reuse it, so a repeated
 * send is a harmless duplicate on the server.
 *
 * Mounted by the driver layout, so navigating between driver pages never starts a second
 * watcher or a second sender.
 */
export function useDriverTelemetry({
  trip,
  stops,
  intervalMs,
  poorAccuracyM,
  refreshAssignment,
  getGpsSequence,
  onTripEnded
}: {
  trip: TelemetryTrip | null;
  stops: TelemetryStop[];
  intervalMs: number;
  poorAccuracyM: number;
  refreshAssignment: () => void;
  getGpsSequence: (tripId: number, signal: AbortSignal) => Promise<number | null>;
  onTripEnded: (reason: 'assignment' | 'trip', tripId: number) => void;
}): TelemetryState {
  const [permission, setPermission] = useState<GpsPermission>('unknown');
  const [fix, setFix] = useState<Fix | null>(null);
  const [connection, setConnection] = useState<TelemetryConnection>('idle');
  const [lastSuccess, setLastSuccess] = useState<number | null>(null);
  const [watchVersion, restartWatch] = useState(0);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [lastFixAt, setLastFixAt] = useState<number | null>(null);
  const [gpsFault, setGpsFault] = useState<GpsFault | null>(null);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const onTripEndedRef = useRef(onTripEnded);
  onTripEndedRef.current = onTripEnded;
  const [cadence, setCadence] = useState<string | null>(null);
  const wake = useRef<(() => void) | null>(null);
  const cancelRequest = useRef<(() => void) | null>(null);
  const latestRef = useRef<Fix | null>(null);
  const sentFixRef = useRef(0);
  const seqRef = useRef(0);
  const pendingRef = useRef<{ timestampMs: number; fix: Fix; body: unknown; attempts: number } | null>(null);

  const activeTripId = trip?.id ?? null;
  const sessionTripIdRef = useRef<number | null>(null);
  const permissionRef = useRef<GpsPermission>(permission);
  permissionRef.current = permission;
  const ownership = useDriverGpsOwner(trip?.source === 'production' && !isDemoTransportActive() ? trip.id : null, getGpsSequence);
  const tripId = ownership.status === 'owner' ? trip?.id ?? null : null;
  const leaseSignal = ownership.signal;
  const [progress, setProgress] = useState<{ id: number; cursor: number } | null>(null);
  const source = trip?.source ?? null;
  const simulatedStops = source === 'simulated' ? stops : null;
  const simulatedInterval = source === 'simulated' ? intervalMs : 0;
  // Reading config must not restart an active sender or reset its retry budget.
  const cadencePolicy = useRef({ intervalMs, poorAccuracyM });
  useEffect(() => { cadencePolicy.current = { intervalMs, poorAccuracyM }; }, [intervalMs, poorAccuracyM]);
  const lastSeq = Math.max(trip?.lastSeq ?? 0, ownership.lastSeq ?? 0);

  // A different trip (or no trip) starts a fresh session: sequence, pending sample and fix state reset.
  // Re-acquiring a lease for the same active trip preserves lastSuccess and confirmed stop progress.
  useEffect(() => {
    const isNewTrip = sessionTripIdRef.current !== activeTripId;
    if (isNewTrip) {
      sessionTripIdRef.current = activeTripId;
      setProgress(null);
      setLastSuccess(null);
      seqRef.current = lastSeq ?? 0;
    } else {
      seqRef.current = Math.max(seqRef.current, lastSeq ?? 0);
    }
    setCadence(null);
    sentFixRef.current = 0;
    latestRef.current = null;
    pendingRef.current = null;
    setGpsNotice(null);
    setFix(null);
    setLastFixAt(null);
    setGpsFault(null);
    setNotice(null);
    setConnection('idle');
    setPermission('unknown');
    // lastSeq is read once per trip; the trip id is what defines a new session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTripId, tripId, leaseSignal]);

  // An assignment refresh can carry a newer sequence, e.g. when recovering an interrupted send.
  useEffect(() => {
    seqRef.current = Math.max(seqRef.current, lastSeq ?? 0);
  }, [lastSeq]);

  // Read the permission before departure without acquiring a location or triggering a prompt.
  useEffect(() => {
    if (tripId !== null || isDemoTransportActive()) return;
    if (window.isSecureContext === false) { setPermission('insecure'); return; }
    if (!navigator.geolocation) { setPermission('unsupported'); return; }
    if (!navigator.permissions?.query) return;
    let active = true;
    let status: PermissionStatus | undefined;
    const update = () => { if (active && status) setPermission(status.state); };
    void navigator.permissions.query({ name: 'geolocation' }).then(result => {
      if (!active) return;
      status = result;
      update();
      result.addEventListener('change', update);
    }).catch(() => { /* Some browsers only expose permission through watchPosition. */ });
    return () => { active = false; status?.removeEventListener('change', update); };
  }, [tripId]);

  // Ages on screen update once a second, and only while a trip is active.
  useEffect(() => {
    if (tripId === null) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [tripId]);

  // A restored mobile tab can keep a watch ID while the underlying location
  // provider has stopped. Replace only a silent watch, never a blocked one.
  useEffect(() => {
    if (tripId === null || source !== 'production' || permission !== 'granted') return;
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      const nowMs = Date.now();
      setNow(nowMs);
      if (nowMs - (latestRef.current?.timestampMs ?? 0) > FIX_STALE_S * 1000) {
        restartWatch(version => version + 1);
      }
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [tripId, source, permission]);

  // Browser connectivity. Sending resumes on the next tick once the network returns.
  useEffect(() => {
    const up = () => {
      setOnline(true);
      setConnection(value => value === 'offline' ? 'idle' : value);
    };
    const down = () => {
      setOnline(false);
      setConnection('offline');
    };
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  // Position source. Permission and errors are surfaced, never hidden.
  useEffect(() => {
    if (tripId === null || source === null) return;
    if (isDemoTransportActive()) {
      // The public demo follows the same simulated route as the Student view. It never reads the device.
      setPermission('granted');
      const sample = () => {
        const demoFix = demoFixFor(tripId);
        if (!demoFix) return;
        latestRef.current = { lat: demoFix.lat, lng: demoFix.lng, accuracyM: 5, headingDeg: null, speedMps: demoFix.speedMps, timestampMs: Date.now() };
        setFix(latestRef.current);
        setLastFixAt(latestRef.current.timestampMs);
      };
      sample();
      const id = setInterval(sample, simulatedInterval);
      return () => clearInterval(id);
    }
    if (source === 'simulated') {
      setPermission('granted');
      if (!simulatedStops?.length) return;
      const path = simulatedPath(simulatedStops, simulatedInterval);
      const terminus = { ...simulatedStops[simulatedStops.length - 1]!, speedMps: 0 };
      const id = setInterval(() => {
        const p = path.next().value ?? terminus;
        latestRef.current = { lat: p.lat, lng: p.lng, accuracyM: 5, headingDeg: null, speedMps: p.speedMps, timestampMs: Date.now() };
        setFix(latestRef.current);
        setLastFixAt(latestRef.current.timestampMs);
      }, simulatedInterval);
      return () => clearInterval(id);
    }
    // Geolocation needs a secure context. Without one the browser never asks, so say so.
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setPermission('insecure');
      setGpsNotice('Location needs a secure (https) page. Open CampusBus over https to share GPS.');
      return;
    }
    if (!navigator.geolocation) {
      setPermission('unsupported');
      return;
    }
    const grantedInitially = permissionRef.current === 'granted';
    setGpsNotice(null);
    setGpsFault(null);
    setPermission('unknown');
    let watching = true;
    let watchId: number | undefined;
    const clear = () => {
      watching = false;
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
      watchId = undefined;
    };
    if (leaseSignal?.aborted) return;
    let receivedCallback = false;
    const success = (pos: GeolocationPosition) => {
        receivedCallback = true;
        const f = fromPosition(pos);
        if (!watching || leaseSignal?.aborted || !Number.isFinite(f.timestampMs) || f.timestampMs <= (latestRef.current?.timestampMs ?? 0)) return;
        if (!isValidLatLng(f)
          || !Number.isFinite(f.accuracyM) || f.accuracyM < 0 || f.accuracyM > 10000
          || f.timestampMs > Date.now() + 5000 || Date.now() - f.timestampMs > FIX_STALE_S * 1000) {
          setGpsFault('unavailable');
          setGpsNotice(Date.now() - f.timestampMs > FIX_STALE_S * 1000 && Number.isFinite(f.accuracyM)
            ? `Stale GPS reading (±${Math.round(f.accuracyM)} m). Waiting for a fresh fix.`
            : 'Invalid GPS reading. Check the device clock and location settings.');
          return;
        }
        setGpsNotice(null);
        latestRef.current = f;
        setFix(f);
        setLastFixAt(f.timestampMs);
        setGpsFault(null);
        setPermission('granted');
        wake.current?.();
    };
    const failure = (err: GeolocationPositionError) => {
        if (!watching) return;
        receivedCallback = true;
        // Each code gets its own state. The browser keeps watching after a timeout or an outage.
        if (err.code === err.PERMISSION_DENIED) {
          clear();
          cancelRequest.current?.();
          latestRef.current = null;
          pendingRef.current = null;
          setFix(null);
          setLastFixAt(null);
          setConnection('idle');
          setPermission('denied');
          setGpsFault('denied');
          setGpsNotice('Location permission is blocked. Allow location for this site, then retry GPS while parked.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsFault('unavailable');
          setGpsNotice('GPS signal is unavailable. Move to an open area. Sending resumes when a fix arrives.');
        } else {
          setGpsFault('timeout');
          setGpsNotice('GPS did not respond in time. Still trying.');
        }
    };
    try {
      watchId = navigator.geolocation.watchPosition(success, failure,
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 20_000 });
      if (!watching) clear();
    } catch {
      setGpsFault('unavailable');
      setGpsNotice('This browser could not start GPS. Check location settings while parked.');
      return;
    }
    // Some providers only emit a watch callback on movement. Ask for
    // a genuinely fresh capture when quiet, never re-stamp the last point.
    // A one-shot read cannot be cancelled, so its callbacks share the lease.
    let pendingCapture = false;
    let nextCapture = 0;
    const quiet = window.setInterval(() => {
      // A timeout or invalid first fix must also be recoverable. Do not
      // issue a second permission request while the first prompt is open.
      if (!watching || pendingCapture || document.hidden
          || (!receivedCallback && !grantedInitially && permissionRef.current !== 'granted')
          || Date.now() < nextCapture
          || Date.now() - (latestRef.current?.timestampMs ?? 0) < 8_000) return;
      pendingCapture = true;
      nextCapture = Date.now() + 8_000;
      try {
        navigator.geolocation.getCurrentPosition(pos => {
          pendingCapture = false;
          success(pos);
        }, err => {
          pendingCapture = false;
          if (err.code === err.PERMISSION_DENIED) failure(err);
        }, { maximumAge: 0, enableHighAccuracy: true, timeout: 6_000 });
      } catch {
        pendingCapture = false;
      }
    }, 4000);
    leaseSignal?.addEventListener('abort', clear, { once: true });
    return () => {
      window.clearInterval(quiet);
      leaseSignal?.removeEventListener('abort', clear);
      clear();
    };
  }, [tripId, source, simulatedInterval, simulatedStops, watchVersion, leaseSignal]);

  // Sender. One in-flight sample at a time, with bounded retries that reuse the same seq.
  useEffect(() => {
    if (tripId === null || source === null) return;
    const adaptive = source === 'production' && !isDemoTransportActive();
    const budget = adaptive ? driverPowerBudget() : () => null;
    let previous: Fix | null = null;
    let sentAt = 0;
    let retryAt = 0;
    let rateLimitedUntil = 0;
    let timer: number | undefined;
    let sending = false;
    let stopped = false;
    let nextRefreshAt = 0;
    const syncSequence = () => {
      if (source !== 'production' || Date.now() < nextRefreshAt) return;
      nextRefreshAt = Date.now() + 30_000;
      refreshAssignment();
    };
    let controller = new AbortController();
    const abort = () => {
      stopped = true;
      window.clearTimeout(timer);
      controller.abort();
    };
    leaseSignal?.addEventListener('abort', abort, { once: true });
    const isStale = (timestampMs: number) => Date.now() - timestampMs > FIX_STALE_S * 1000;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void send(); }, delay);
    };
    const send = async () => {
      if (stopped || leaseSignal?.aborted || sending || !navigator.onLine) return;
      if (adaptive && retryAt > Date.now()) {
        schedule(retryAt - Date.now());
        return;
      }
      if (pendingRef.current && isStale(pendingRef.current.timestampMs)) {
        pendingRef.current = null;
        setConnection('idle');
        setNotice('The queued location expired. Waiting for a fresh GPS fix.');
      }
      if (!pendingRef.current) {
        const f = latestRef.current;
        if (!f || f.timestampMs <= sentFixRef.current || isStale(f.timestampMs)) {
          if (rateLimitedUntil > 0 && Date.now() >= rateLimitedUntil) {
            rateLimitedUntil = 0;
            setConnection('idle');
          }
          return;
        }
        if (adaptive) {
          const policy = driverCadence(f, previous, budget(), cadencePolicy.current.intervalMs, cadencePolicy.current.poorAccuracyM);
          if (policy.delay === null) {
            setNotice(policy.reason);
            setCadence('Waiting for GPS');
            return;
          }
          setCadence(`${policy.reason} · ${policy.delay / 1000}s target`);
          const remaining = sentAt + policy.delay - Date.now();
          if (remaining > 0) {
            schedule(remaining);
            return;
          }
        }
        sentFixRef.current = f.timestampMs;
        const seq = ++seqRef.current;
        pendingRef.current = {
          timestampMs: f.timestampMs,
          fix: f,
          attempts: 0,
          body: {
            seq,
            lat: f.lat,
            lng: f.lng,
            accuracyM: f.accuracyM,
            recordedAt: new Date(f.timestampMs).toISOString(),
            headingDeg: f.headingDeg,
            speedMps: f.speedMps,
            source
          }
        };
      }
      const pending = pendingRef.current;
      sending = true;
      setConnection('sending');
      const sendStartedAt = Date.now();
      sentAt = sendStartedAt;
      controller = new AbortController();
      cancelRequest.current = () => controller.abort();
      const signal = readSignal(controller.signal, 15_000);
      try {
        const result = await api<{ accepted: boolean; acceptedAt?: string; serverTime?: string; nextStopIndex?: number }>('POST', `/api/driver/trips/${tripId}/telemetry`, pending.body,
          signal);
        if (controller.signal.aborted || pendingRef.current !== pending) return;
        pendingRef.current = null;
        // A receipt can reach the driver before a route broadcast, or while
        // the socket is down. Never project a local GPS fix onto the route.
        const cursor = result.nextStopIndex;
        if (source === 'production' && cursor !== undefined && Number.isSafeInteger(cursor) && cursor >= 0) {
          setProgress(previous => previous?.id === tripId && previous.cursor >= cursor ? previous : { id: tripId, cursor });
        }
        const receiptTime = Date.parse(result.acceptedAt ?? '');
        const serverTime = Date.parse(result.serverTime ?? '');
        if (Number.isFinite(receiptTime) && Number.isFinite(serverTime)) {
          // Use the send time as a conservative bound; response delay cannot make a fix fresher.
          const localReceipt = sendStartedAt - Math.max(0, serverTime - receiptTime);
          setLastSuccess((previous) => Math.max(previous ?? 0, localReceipt));
        } else if (result.accepted) {
          setLastSuccess(Date.now());
        } else {
          setConnection('idle');
          syncSequence();
          setNotice('Duplicate update. Waiting for a new GPS fix.');
          return;
        }
        previous = pending.fix;
        retryAt = 0;
        rateLimitedUntil = 0;
        setConnection('idle');
        setNotice(null);
      } catch (err) {
        if (controller.signal.aborted || pendingRef.current !== pending) return;
        if (err instanceof ApiError && [401, 403, 404, 409].includes(err.status)) {
          stopped = true;
          pendingRef.current = null;
          // NO_ASSIGNMENT and BUS/ROUTE disabled mean the driver lost the bus, not the trip.
          onTripEndedRef.current(err.code === 'NO_ASSIGNMENT' ? 'assignment' : 'trip', tripId);
          return;
        }
        if (err instanceof ApiError && err.status === 422) {
          // The server rejected this sample. Drop it; the next fix goes out with a new seq.
          pendingRef.current = null;
          if (err.code === 'OUT_OF_ORDER') syncSequence();
          setNotice(`Sample not used: ${err.message}`);
          setConnection('idle');
          return;
        }
        if (adaptive && err instanceof ApiError && err.status === 429) {
          const details = err.details as { retryAfterS?: number } | undefined;
          const delayMs = details && typeof details.retryAfterS === 'number' && Number.isFinite(details.retryAfterS) && details.retryAfterS > 0
            ? Math.min(60_000, details.retryAfterS * 1000)
            : 30_000;
          // Drop the sample so the 30s backoff never holds an expired fix; fresh fixes resume afterward.
          pendingRef.current = null;
          rateLimitedUntil = Date.now() + delayMs;
          retryAt = rateLimitedUntil;
          setConnection('retrying');
          setNotice('Sending too fast. Waiting briefly before sending the next fresh GPS fix.');
          return;
        }
        if (isNetworkError(err) || (err instanceof ApiError && err.status >= 500)) {
          pending.attempts += 1;
          retryAt = Date.now() + 3000 * 2 ** (pending.attempts - 1);
          if (pending.attempts >= MAX_RETRIES) {
            pendingRef.current = null;
            setConnection('offline');
            setNotice('Cannot reach the server. Location will resume when the connection returns.');
          } else {
            setConnection('retrying');
          }
          return;
        }
        pendingRef.current = null;
        setConnection('idle');
        setNotice(err instanceof Error ? err.message : 'Unexpected error while sending location.');
      } finally {
        releaseReadSignal(signal);
        sending = false;
        if (!stopped) cancelRequest.current = null;
        // A callback may have arrived while the request was in flight.
        // Coalesce to one newest fix; never drain a historical queue.
        if (adaptive && !stopped && (pendingRef.current || (latestRef.current?.timestampMs ?? 0) > sentFixRef.current)) {
          schedule(Math.max(0, retryAt - Date.now()));
        }
      }
    };
    const resume = () => { void send(); };
    const reconnect = () => {
      if (adaptive && !sending && (latestRef.current?.timestampMs ?? 0) > sentFixRef.current) {
        pendingRef.current = null;
        if (Date.now() >= rateLimitedUntil) retryAt = 0;
      }
      resume();
    };
    window.addEventListener('online', reconnect);
    const id = adaptive ? undefined : setInterval(resume, simulatedInterval);
    if (adaptive) {
      wake.current = resume;
      resume();
    }
    return () => {
      window.removeEventListener('online', reconnect);
      leaseSignal?.removeEventListener('abort', abort);
      wake.current = null;
      cancelRequest.current = null;
      abort();
      if (id !== undefined) clearInterval(id);
    };
  }, [tripId, source, simulatedInterval, refreshAssignment, leaseSignal]);

  const ageS = lastSuccess ? Math.max(0, Math.round((now - lastSuccess) / 1000)) : null;
  const fixAgeS = lastFixAt ? Math.max(0, Math.round((now - lastFixAt) / 1000)) : null;
  const fixStale = source !== 'simulated' && fixAgeS !== null && fixAgeS > FIX_STALE_S;
  const standby = ownership.status === 'standby';
  return {
    standby,
    cadence,
    confirmedStopIndex: progress && progress.id === tripId ? progress.cursor : null,
    permission,
    fix,
    fixAgeS,
    fixStale,
    gpsFault,
    connection,
    online,
    lastSuccessAgeS: ageS,
    notice: standby ? 'Another tab is sharing GPS for this trip. This tab takes over when it becomes the visible GPS tab.' : gpsNotice ?? notice,
    retryGps: () => restartWatch(version => version + 1)
  };
}
