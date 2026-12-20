import { useEffect, useState } from 'react';
import { haversineMeters, isValidLatLng, type BusLive, type LatLng, type TrackingStatus } from '@campusbus/shared';
import type { RouteStop } from '../../lib/studentData';

type LocalFix = LatLng & { accuracyM: number; timestamp: number };
const MAX_AGE_MS = 30_000;
const MAX_ACCURACY_M = 50;

/** The fix lives only in this mounted dashboard. No telemetry, storage or analytics. */
function useLocalFix(enabled: boolean) {
  const [fix, setFix] = useState<LocalFix | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!enabled) return;
    if (!window.isSecureContext || !navigator.geolocation) {
      setMessage('Device location requires a secure browser with location support.');
      return;
    }
    const geo = navigator.geolocation;
    let watcher: number | undefined;
    let expiry: number | undefined;
    let generation = 0;
    let denied = false;
    let lastTimestamp = 0;
    function clear(message: string) {
      window.clearTimeout(expiry);
      setFix(null);
      setMessage(message);
    }
    function stop() {
      generation++;
      if (watcher !== undefined) geo.clearWatch(watcher);
      watcher = undefined;
      window.clearTimeout(expiry);
    }
    function pause() {
      stop();
      if (!denied) clear('Location paused while this page is hidden.');
    }
    function start() {
      if (denied) return;
      stop();
      if (document.hidden) return clear('Location paused while this page is hidden.');
      const id = generation;
      clear('Finding your location…');
      try {
        watcher = geo.watchPosition(({ coords, timestamp }) => {
          if (id !== generation || !Number.isFinite(timestamp) || timestamp <= lastTimestamp) return;
          const point = { lat: coords.latitude, lng: coords.longitude, accuracyM: coords.accuracy, timestamp };
          const age = Date.now() - timestamp;
          if (age < -2_000 || age >= MAX_AGE_MS || !isValidLatLng(point)
            || !Number.isFinite(point.accuracyM) || point.accuracyM <= 0) return clear('Waiting for a fresh location…');
          lastTimestamp = timestamp;
          if (point.accuracyM > MAX_ACCURACY_M) return clear('Your location is too imprecise. Waiting for better GPS…');
          window.clearTimeout(expiry);
          setFix(point);
          setMessage('');
          expiry = window.setTimeout(() => clear('Your location expired. Waiting for a fresh fix…'), MAX_AGE_MS - age);
        }, error => {
          if (id !== generation) return;
          if (error.code === 1) {
            denied = true;
            stop();
            clear('Location blocked. Allow it in browser settings and turn location on again. Bus tracking still works.');
          } else {
            clear(error.code === 3 ? 'Location timed out. Waiting for GPS…' : 'Location unavailable. Waiting for GPS…');
          }
        }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 });
        // Some embedded browsers report denial before returning the ID.
        if (id !== generation) stop();
      } catch {
        clear('Location unavailable. Check your browser permissions.');
      }
    }
    start();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted && watcher === undefined) start();
    };
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', start);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', restore);
      setFix(null);
      setMessage('');
    };
  }, [enabled]);

  return { fix: enabled ? fix : null, message };
}

type Zone = { key: string; near: boolean; pendingAt: number | null };
/** Require sustained evidence from distinct GPS samples. Re-renders cannot complete a crossing. */
function useNearby(fix: LocalFix | null, bus: BusLive | null, radius: number) {
  const point = bus?.position;
  const key = `${bus?.busId}:${bus?.tripId}:${radius}`;
  const [zone, setZone] = useState<Zone | null>(null);
  const distance = fix && point ? haversineMeters(fix, point) : null;
  const error = fix && point ? fix.accuracyM + point.accuracyM : Infinity;
  const busTime = point?.recordedAt;
  const viewerTime = fix?.timestamp;
  useEffect(() => {
    if (distance === null || !busTime || !viewerTime) {
      setZone(null);
      return;
    }
    setZone(previous => {
      const state = previous?.key === key ? previous : { key, near: false, pendingAt: null };
      const crossing = state.near
        ? distance - error > radius + Math.max(15, radius * 0.2)
        : distance + error <= radius;
      if (!crossing) return state.pendingAt === null ? state : { ...state, pendingAt: null };
      const now = performance.now();
      if (state.pendingAt === null || now - state.pendingAt > MAX_AGE_MS) return { ...state, pendingAt: now };
      if (now - state.pendingAt < 4_000) return state;
      return { key, near: !state.near, pendingAt: null };
    });
  }, [key, distance, error, busTime, viewerTime, radius]);
  return distance !== null && zone?.key === key && zone.near;
}

export function useStudentLocation(allowed: boolean, bus: BusLive | null, status: TrackingStatus | null) {
  const [enabled, setEnabled] = useState(false);
  const [radius, setRadius] = useState(100);
  const { fix, message } = useLocalFix(allowed && enabled);
  const tracked = bus?.tripActive && bus.tripId !== null && (!bus.completed || bus.atStopPosition != null) && status === 'LIVE'
    && bus.position && isValidLatLng(bus.position) && Number.isFinite(bus.position.accuracyM)
    && bus.position.accuracyM >= 0 && bus.position.accuracyM <= MAX_ACCURACY_M
    ? bus : null;
  const nearby = useNearby(fix, tracked, radius);
  return { enabled, setEnabled, radius, setRadius, fix, message, tracked, nearby };
}

const compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function relativePosition(from: LocalFix, to: LatLng, accuracyM = 0) {
  const distance = haversineMeters(from, to);
  if (distance <= from.accuracyM + accuracyM) return 'Within GPS accuracy';
  const rad = Math.PI / 180;
  const delta = (to.lng - from.lng) * rad;
  const a = from.lat * rad, b = to.lat * rad;
  const bearing = Math.atan2(Math.sin(delta) * Math.cos(b),
    Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta)) / rad;
  const heading = compass[(Math.round(bearing / 45) + 8) % 8];
  const value = distance >= 1000 ? `${(distance / 1000).toFixed(1)} km` : `${Math.max(1, Math.round(distance))} m`;
  return `~${value} ${heading}`;
}

export function StudentLocation({ location, stop, bus }: {
  location: ReturnType<typeof useStudentLocation>;
  stop: RouteStop | undefined;
  bus: BusLive | null;
}) {
  const { enabled, setEnabled, radius, setRadius, fix, message, tracked, nearby } = location;
  return <div className="nb-local-position">
    <div>
      <button type="button" className="nb-btn" aria-pressed={enabled} onClick={() => setEnabled(!enabled)}>
        {enabled ? 'Stop using my location' : 'Use my location'}
      </button>
      {enabled && <label className="nb-select-label">Nearby radius
        <select value={radius} onChange={event => setRadius(Number(event.target.value))}>
          {[50, 100, 150, 250].map(value => <option key={value} value={value}>{value} m</option>)}
        </select>
      </label>}
    </div>
    <span className="nb-muted">Only on this screen. CampusBus never saves or sends your location.</span>
    {enabled && <>
      <strong role="status">{message || (nearby ? `Near ${tracked?.busCode} · Boarding unconfirmed`
        : !bus ? 'Choose a bus to compare locations.' : !tracked ? 'Waiting for live bus GPS.' : '')}</strong>
      {fix && <>
        {tracked?.position && <span><b>{tracked.busCode}</b> · {relativePosition(fix, tracked.position, tracked.position.accuracyM)}</span>}
        {stop && <span><b>To {stop.name}</b> · {relativePosition(fix, stop)}</span>}
        <span className="nb-muted">Straight-line distances · Your GPS ±{Math.ceil(fix.accuracyM)} m</span>
      </>}
    </>}
  </div>;
}
