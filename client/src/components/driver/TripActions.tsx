import { useEffect, useState } from 'react';
import { useIsDemo } from '../../lib/rolePath';
import { useThresholds } from '../../lib/config';
import { kolkataIsoWeekday } from '../../lib/studentData';
import { Icon } from '../student/Icons';
import { useDriver } from './DriverLayout';
import { gpsSummary, permissionText } from './DriverParts';

/** The primary action for the trip. One clear start or end control, plus the status update while a trip runs. */
export function TripActions() {
  const demo = useIsDemo();
  const d = useDriver();
  const a = d.data?.assignment ?? null;
  const [scheduleId, setScheduleId] = useState('');
  const [day, setDay] = useState(() => kolkataIsoWeekday(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setDay(kolkataIsoWeekday(Date.now())), 30_000);
    return () => clearInterval(timer);
  }, []);
  const todaysDepartures = d.data?.route?.schedules.filter(entry => entry.days.includes(day)) ?? [];
  const selectedDeparture = todaysDepartures.find(entry => String(entry.id) === scheduleId);
  const canStart = Boolean(a) && !d.trip && !d.busy && d.telemetry.online && !d.loadError;

  let hint: string;
  if (demo) hint = d.trip ? 'Switch roles to follow this trip in the same tab.' : 'Simulated location only. Your GPS stays off.';
  else if (d.trip) hint = 'Park before using controls. Locking your screen or switching tabs may pause GPS.';
  else if (!d.telemetry.online) hint = 'Reconnect before starting your trip.';
  else if (d.loadError) hint = 'Refresh your assignment before starting.';
  else if (d.busy) hint = 'Starting…';
  else hint = 'Start while parked and wait for a server receipt.';

  return (
    <section className="nb-panel nb-ops-actions" aria-labelledby="actions-title">
      <h2 id="actions-title" className="nb-card-title">Trip Controls</h2>
      {!demo && !d.trip && <div className="driver-readiness">
        <Icon name="navigate" size={18} />
        GPS · {d.telemetry.permission === 'unknown' ? 'Checked at start' : permissionText(d.telemetry)}
      </div>}
      {!demo && !d.trip && todaysDepartures.length > 0 && (
        <label className="nb-field nb-ops-schedule">
          <span>Published departure</span>
          <select disabled={!canStart} value={selectedDeparture?.id ?? ''} onChange={(event) => setScheduleId(event.target.value)}>
            <option value="">Unscheduled trip</option>
            {todaysDepartures.map((entry) => <option key={entry.id} value={entry.id}>{entry.departureTime} IST{entry.direction ? ' · ' + entry.direction : ''}</option>)}
          </select>
        </label>
      )}
      <div className="nb-ops-actions-row">
        {!d.trip ? (
          <button
            type="button"
            className="nb-btn nb-btn-go nb-ops-primary"
            aria-label={demo ? "Start simulated trip" : "Start trip and share location"}
            disabled={!canStart}
            onClick={() => void d.startTrip(demo ? 'simulated' : 'production', selectedDeparture?.id)}
          >
            <Icon name="play" size={22} /> {demo ? 'Start simulated trip' : 'Start Trip'}
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn-danger nb-ops-primary" disabled={d.busy} onClick={() => d.openDialog('end')}>
            <Icon name="stop" size={22} /> End Trip
          </button>
        )}
        <button type="button" className="nb-btn nb-ops-secondary-action" onClick={() => d.openDialog('issue')}>
          <Icon name="alert" size={20} /> Report issue
        </button>
      </div>
      {d.trip && !demo && <DeliveryStrip />}
      {d.trip && d.telemetry.notice && <p className="nb-alert nb-alert-warn" role="status">{d.telemetry.notice}</p>}
      <p className="nb-muted nb-ops-hint" role="status">
        {!a && d.data !== null ? 'Start is unavailable until a bus is assigned.' : hint}
      </p>
      {d.trip?.source === 'production' && !d.telemetry.standby && (d.telemetry.gpsFault || d.telemetry.fixStale) &&
        <button type="button" className="nb-btn" onClick={d.telemetry.retryGps}>Retry GPS</button>}
      {!demo && d.simulationAllowed && !d.trip && a && d.data?.route && (
        <button type="button" className="nb-btn nb-btn-quiet nb-ops-sim" onClick={() => void d.startTrip('simulated')} disabled={d.busy}>
          Start simulated trip (dev only)
          <span className="sr-only"> Uses a simulated route, not GPS. Available only in development.</span>
        </button>
      )}
    </section>
  );
}

/** Device fixes and server receipts can age independently. No timer in the live region. */
function DeliveryStrip() {
  const { telemetry: t, trip } = useDriver();
  const thresholds = useThresholds();
  const blocked = ['denied', 'unsupported', 'insecure'].includes(t.permission);
  const confirmed = t.lastSuccessAgeS !== null && t.lastSuccessAgeS <= thresholds.liveMaxAgeS;
  const receipt = t.standby ? 'Standby' : !t.online ? 'Offline' : t.connection === 'offline' ? 'Unreachable'
    : t.connection === 'retrying' ? 'Retrying' : t.connection === 'sending' ? 'Sending'
    : confirmed ? 'Connected' : t.lastSuccessAgeS !== null ? 'Stale' : 'Waiting';
  const gps = t.standby ? 'Other tab' : t.permission === 'denied' ? 'Denied' : blocked ? 'Unavailable' : t.gpsFault ? 'No signal' : t.fixStale && t.fix ? 'Stale'
    : !t.fix ? 'Waiting' : t.fix.accuracyM > thresholds.poorAccuracyM ? 'Weak' : 'Acquired';
  return (
    <div className="telemetry">
      <span className="sr-only" role="status" aria-atomic="true">
        GPS {gps}. {t.standby ? 'This tab is on standby.' : !t.online || t.connection === 'offline'
          ? 'Delivery interrupted.' : confirmed ? 'Server delivery confirmed.' : 'Awaiting a recent server receipt.'}
      </span>
      <dl className="nb-duty-signals nb-gps-facts driver-transmission">
        <div className={gps === 'Acquired' ? 'is-confirmed' : ''}><dt>{trip?.source === 'simulated' ? 'Simulation' : 'Device GPS'}</dt><dd><strong>{gps}</strong></dd>
          <dd>{permissionText(t)}</dd></div>
        <div className={receipt === 'Connected' ? 'is-confirmed' : ''}><dt>Server</dt><dd><strong>{receipt}</strong></dd>
          <dd>{t.lastSuccessAgeS !== null ? `Last accepted ${t.lastSuccessAgeS}s ago` : t.standby ? 'No sends here' : 'Awaiting first accepted fix'}</dd></div>
      </dl>
      <details>
        <summary>GPS details</summary>
        <p>{gpsSummary(t)}</p>
        {trip?.source === 'production' && !t.standby && !t.gpsFault && !t.fixStale &&
          <button type="button" className="nb-btn" onClick={t.retryGps}>Retry GPS</button>}
        {trip?.source === 'production' && t.cadence && <p>Transmission · {t.cadence}</p>}
      </details>
    </div>
  );
}
