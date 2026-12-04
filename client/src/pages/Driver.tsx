import { useEffect, useRef, useState, type FormEvent } from 'react';
import { INCIDENT_LABELS, INCIDENT_TYPES, formatKolkataTime, type IncidentType, type TelemetrySource } from '@campusbus/shared';
import { Shell } from '../components/Shell';
import { ApiError, api, isNetworkError } from '../lib/api';
import { fromPosition, simulatedPath, type Fix, type GpsPermission } from '../lib/gps';
import { useApiData } from '../lib/useApiData';

interface Assignment {
  assignment: { id: number; busCode: string; routeId: number; routeCode: string; routeName: string } | null;
  route: { stops: { name: string; lat: number; lng: number }[] } | null;
  activeTrip: { id: number; source: TelemetrySource; lastSeq: number | null; nextStopIndex: number; startedAt: string } | null;
  telemetryIntervalMs: number;
}

const NAV = [{ to: '/driver', label: 'Trip' }];
const SEND_EVERY_MS = 5000;
const MAX_RETRIES = 3;

export function Driver() {
  const data = useApiData<Assignment>('/api/driver/assignment');
  // Simulation is offered only where the server allows it (development). Production never shows it.
  const settings = useApiData<{ simulatedGpsAllowed: boolean }>('/api/config');
  const [trip, setTrip] = useState<Assignment['activeTrip']>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);

  useEffect(() => {
    if (data.data && !loaded.current) {
      loaded.current = true;
      setTrip(data.data.activeTrip);
    }
  }, [data.data]);

  const startTrip = async (source: TelemetrySource) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ trip: { id: number; source: TelemetrySource; lastSeq: number | null; nextStopIndex: number; startedAt: string } }>(
        'POST',
        '/api/driver/trips',
        { source }
      );
      setTrip(r.trip);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not start the trip.');
    } finally {
      setBusy(false);
    }
  };

  const endTrip = async () => {
    if (!trip) return;
    setBusy(true);
    try {
      await api('POST', `/api/driver/trips/${trip.id}/end`, {});
      setTrip(null);
      setMessage('Trip ended. Location sharing has stopped.');
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not end the trip. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (data.loading && !data.data) return <Shell title="Driver" nav={NAV}><p role="status">Loading…</p></Shell>;
  if (data.error) return <Shell title="Driver" nav={NAV}><p className="alert alert-error" role="alert">{data.error}</p></Shell>;
  const a = data.data?.assignment;
  if (!a) {
    return (
      <Shell title="Driver" nav={NAV}>
        <p className="empty">You have no bus assigned. Contact the transport office.</p>
      </Shell>
    );
  }

  return (
    <Shell title="Driver trip" nav={NAV}>
      <section className="card" aria-labelledby="assign-heading">
        <h2 id="assign-heading" className="card-title">{a.busCode} · {a.routeName}</h2>
        <p className="muted">{a.routeCode}</p>
        {message && <p className="alert" role="status">{message}</p>}
        {!trip ? (
          <div className="cta-row">
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => startTrip('production')}>
              Start trip and share location
            </button>
            {data.data?.route && settings.data?.simulatedGpsAllowed && <SimulationButton disabled={busy} onStart={() => startTrip('simulated')} />}
          </div>
        ) : (
          <>
            <p className="badge badge-live"><span className="badge-dot" aria-hidden="true" />Trip active since {formatKolkataTime(trip.startedAt)}{trip.source === 'simulated' ? ' · SIMULATED GPS (development)' : ''}</p>
            <button className="btn btn-danger" type="button" disabled={busy} onClick={endTrip}>End trip</button>
            <TelemetryPanel
              key={trip.id}
              trip={trip}
              stops={data.data?.route?.stops ?? []}
              intervalMs={data.data?.telemetryIntervalMs ?? SEND_EVERY_MS}
              onTripEnded={() => {
                setTrip(null);
                setMessage('The server closed this trip. Start a new trip to share location.');
              }}
            />
          </>
        )}
      </section>
      <IncidentForm />
    </Shell>
  );
}

function SimulationButton({ disabled, onStart }: { disabled: boolean; onStart: () => void }) {
  return (
    <button className="btn" type="button" disabled={disabled} onClick={onStart} aria-describedby="sim-note">
      Start simulated trip (dev only)
      <span id="sim-note" className="sr-only"> Uses a simulated route, not GPS. Available only in development.</span>
    </button>
  );
}

interface PanelProps {
  trip: { id: number; source: TelemetrySource; lastSeq: number | null };
  stops: { lat: number; lng: number }[];
  intervalMs: number;
  onTripEnded: () => void;
}

/**
 * Shares location for one trip. Production trips use the browser's watchPosition.
 * Simulated trips replay a route. Every sample carries a sequence number; retries
 * reuse it, so the server can treat a repeated send as a harmless duplicate.
 */
function TelemetryPanel({ trip, stops, intervalMs, onTripEnded }: PanelProps) {
  const [permission, setPermission] = useState<GpsPermission>('unknown');
  const [fix, setFix] = useState<Fix | null>(null);
  const [connection, setConnection] = useState<'idle' | 'sending' | 'retrying' | 'offline'>('idle');
  const [lastSuccess, setLastSuccess] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [lastFixAt, setLastFixAt] = useState<number | null>(null);
  const [gpsFault, setGpsFault] = useState<'denied' | 'unavailable' | 'timeout' | null>(null);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const onTripEndedRef = useRef(onTripEnded);
  onTripEndedRef.current = onTripEnded;
  const latestRef = useRef<Fix | null>(null);
  const sentFixRef = useRef(0);
  const seqRef = useRef(trip.lastSeq ?? 0);
  const pendingRef = useRef<{ seq: number; body: unknown; attempts: number } | null>(null);
  const stoppedRef = useRef(false);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  // Browser connectivity. Sending resumes on the next tick once the network returns.
  useEffect(() => {
    const up = () => setOnline(true);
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

  // Real GPS. Permission and errors are surfaced, never hidden.
  useEffect(() => {
    if (trip.source === 'simulated') {
      setPermission('granted');
      let i = 0;
      const path = simulatedPath(stops);
      if (path.length === 0) return;
      const id = setInterval(() => {
        const p = path[i % path.length]!;
        i++;
        latestRef.current = { lat: p.lat, lng: p.lng, accuracyM: 5, headingDeg: null, speedMps: 8, timestampMs: Date.now() };
        setFix(latestRef.current);
      }, intervalMs);
      return () => clearInterval(id);
    }
    if (!navigator.geolocation) {
      setPermission('unsupported');
      return;
    }
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const f = fromPosition(pos);
        latestRef.current = f;
        setFix(f);
        setLastFixAt(Date.now());
        setGpsFault(null);
        setPermission('granted');
      },
      (err) => {
        // Each code gets its own state. The browser keeps watching after a timeout or an outage.
        if (err.code === err.PERMISSION_DENIED) {
          setPermission('denied');
          setGpsFault('denied');
          setNotice('Location permission is blocked. Allow location for this site, then end and restart the trip.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsFault('unavailable');
          setNotice('GPS signal is unavailable. Move to an open area. Sending resumes when a fix arrives.');
        } else {
          setGpsFault('timeout');
          setNotice('GPS did not respond in time. Still trying.');
        }
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20_000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [trip.source, intervalMs, stops]);

  // Sender. One in-flight sample at a time, with bounded retries using the same seq.
  useEffect(() => {
    const send = async () => {
      if (stoppedRef.current) return;
      if (!pendingRef.current) {
        const f = latestRef.current;
        if (!f || f.timestampMs <= sentFixRef.current) return;
        sentFixRef.current = f.timestampMs;
        pendingRef.current = {
          seq: seqRef.current + 1,
          attempts: 0,
          body: {
            seq: seqRef.current + 1,
            lat: f.lat,
            lng: f.lng,
            accuracyM: f.accuracyM,
            recordedAt: new Date(f.timestampMs).toISOString(),
            headingDeg: f.headingDeg,
            speedMps: f.speedMps,
            source: trip.source
          }
        };
      }
      const pending = pendingRef.current;
      setConnection('sending');
      try {
        const r = await api<{ accepted: boolean; reason?: string }>('POST', `/api/driver/trips/${trip.id}/telemetry`, pending.body);
        seqRef.current = pending.seq;
        pendingRef.current = null;
        setLastSuccess(Date.now());
        setConnection('idle');
        if (!r.accepted && r.reason === 'DUPLICATE') setNotice(null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          stoppedRef.current = true;
          pendingRef.current = null;
          onTripEndedRef.current();
          return;
        }
        if (err instanceof ApiError && err.status === 422) {
          // The server rejected this sample. Drop it; the next fix will be sent with the same seq.
          pendingRef.current = null;
          setNotice(`Sample not used: ${err.message}`);
          setConnection('idle');
          return;
        }
        if (isNetworkError(err) || (err instanceof ApiError && err.status >= 500)) {
          pending.attempts += 1;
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
        setNotice(err instanceof Error ? err.message : 'Unexpected error while sending location.');
      }
    };
    const id = setInterval(() => void send(), intervalMs);
    return () => clearInterval(id);
  }, [trip.id, trip.source, intervalMs]);

  const ageS = lastSuccess ? Math.round((now - lastSuccess) / 1000) : null;
  const fixAgeS = lastFixAt ? Math.round((now - lastFixAt) / 1000) : null;
  const fixStale = trip.source !== 'simulated' && fixAgeS !== null && fixAgeS > 30;
  const connectionText =
    !online ? 'Offline. Location will resume when the connection returns.' : connection === 'offline' ? 'Offline' : connection === 'retrying' ? 'Retrying…' : 'Connected';
  const permissionText: Record<GpsPermission, string> = {
    unknown: 'Checking…',
    prompt: 'Not yet allowed. Your browser will ask.',
    granted: 'Allowed',
    denied: 'Blocked in browser settings',
    unsupported: 'Not supported by this browser'
  };

  return (
    <div className="telemetry" aria-live="polite">
      <h3>Location sharing</h3>
      <dl className="status-grid">
        <dt>Permission</dt>
        <dd>{permissionText[permission]}</dd>
        <dt>GPS accuracy</dt>
        <dd>{fix ? `±${Math.round(fix.accuracyM)} m${fix.accuracyM > 50 ? ' (weak)' : ''}` : 'No fix yet'}</dd>
        <dt>Last GPS fix</dt>
        <dd>{fixAgeS === null ? 'None yet' : `${fixAgeS}s ago${fixStale ? ' · may be stale' : ''}`}</dd>
        <dt>Connection</dt>
        <dd>{connectionText}</dd>
        <dt>Last successful update</dt>
        <dd>{ageS === null ? 'None yet' : `${ageS}s ago`}</dd>
      </dl>
      {gpsFault === 'unavailable' && <p className="alert alert-warn" role="status">GPS signal unavailable on this device right now.</p>}
      {notice && <p className="alert alert-warn" role="status">{notice}</p>}
      {permission === 'denied' && <p className="muted">Open your browser's site settings, allow location, then end and restart the trip.</p>}
      <p className="fineprint">Browsers pause GPS when the screen locks or the page is in the background. Keep this page open and the screen on during the trip.</p>
    </div>
  );
}

function IncidentForm() {
  const [type, setType] = useState<IncidentType>('BREAKDOWN');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await api('POST', '/api/driver/incidents', { type, note: note.trim() || undefined });
      setNote('');
      setStatus('Alert sent to the transport office. This does not contact emergency services.');
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'Could not send the alert.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" aria-labelledby="incident-heading">
      <h2 id="incident-heading">Report an incident</h2>
      {status && <p className="alert" role="status">{status}</p>}
      <form onSubmit={onSubmit}>
        <fieldset className="field">
          <legend>Type</legend>
          <div className="radio-row">
            {INCIDENT_TYPES.map((t) => (
              <label key={t} className="radio">
                <input type="radio" name="incident-type" value={t} checked={type === t} onChange={() => setType(t)} />
                {INCIDENT_LABELS[t]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="incident-note">Note (optional, 500 characters)</label>
          <textarea id="incident-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
        </div>
        <button className="btn btn-danger" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send alert to office'}</button>
      </form>
    </section>
  );
}
