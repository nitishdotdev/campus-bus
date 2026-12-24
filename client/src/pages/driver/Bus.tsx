import { demoBusName } from '../../demo/fixtures';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useState } from 'react';
import { api } from '../../lib/api';
import { Link } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { PanelHead, trackingSentence } from '../../components/driver/DriverParts';
import { StatusBadge } from '../../components/StatusBadge';
import { Icon } from '../../components/student/Icons';
import { useAuth } from '../../lib/auth';

const NOT_AVAILABLE = 'Not available';

/** Tied to one assignment identity by its React key. Never carry success into a replacement. */
function AssignmentConfirmation({ id, acknowledgedAt, refresh }: { id: number; acknowledgedAt: string | null; refresh: () => void }) {
  const demo = useIsDemo();
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    if (saving) return;
    setSaving(true); setError(null);
    try {
      const result = await api<{ acknowledgedAt: string }>('POST', `/api/driver/assignments/${id}/acknowledge`, {});
      setReceipt(result.acknowledgedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not confirm your assignment. Try again.');
    } finally {
      setSaving(false); refresh();
    }
  };
  const timestamp = acknowledgedAt ?? receipt;
  return (
    <div>
      {timestamp
        ? <p role="status">Assignment accepted <time dateTime={timestamp}>{formatKolkataTime(timestamp)}</time>.</p>
        : <><p>{demo ? 'Accept this demo assignment without starting a trip.' : 'Let the transport office know you accept this assignment. This does not start your trip.'}</p>
          <button className="nb-btn" type="button" onClick={() => void accept()} disabled={saving}>{saving ? 'Confirming…' : 'Accept assignment'}</button></>}
      {error && <p className="nb-alert nb-alert-error" role="alert">{error}</p>}
    </div>
  );
}

/** My Bus: the assigned vehicle. Fields the server does not store are shown as Not available. */
export function DriverBusPage() {
  const p = usePath();
  const demo = useIsDemo();
  const d = useDriver();
  const live = useLiveRoute();
  const { user } = useAuth();
  const a = d.data?.assignment ?? null;
  const bus = d.data?.bus ?? null;
  const busName = demo && a ? demoBusName(a.busId, a.busCode) : undefined;
  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId && (demo
    ? !d.trip || b.tripId === d.trip.id
    : b.routeId === a.routeId && (d.trip ? b.tripActive && b.tripId === d.trip.id && b.source === d.trip.source : !b.tripActive))) ?? null : null;
  const status = ownBus && live ? live.statusOf(ownBus) : null;

  return (
    <section className="nb-page" aria-labelledby="bus-title">
      <div className="nb-page-head">
        <div>
          <h1 id="bus-title" className="nb-page-title">My Bus</h1>
          <p className="nb-muted">The vehicle assigned to you. Only the transport office can change assignments.</p>
        </div>
      </div>

      {d.data === null && !d.loadError && <p className="nb-loading-line" role="status">Loading bus details…</p>}
      {d.loadError && <p className="nb-alert nb-alert-error" role="alert">Bus details could not load: {d.loadError}</p>}
      {d.data !== null && !a && (
        <section className="nb-panel" aria-labelledby="no-bus-heading">
          <PanelHead tone="yellow" icon="bus" title="No bus assigned" id="no-bus-heading" />
          <div className="nb-panel-body">
            <p>You have no bus assigned. Contact the transport office to be assigned a bus.</p>
          </div>
        </section>
      )}

      {d.loadError && <button type="button" className="nb-btn" onClick={d.reload}>Retry assignment</button>}
      {a && (
        <>
          <section className="nb-panel" aria-labelledby="bus-facts-heading">
            <PanelHead tone="yellow" icon="bus" title={busName ?? `Bus ${a.busCode}`} id="bus-facts-heading" right={status ? <StatusBadge status={status} /> : undefined} />
            <div className="nb-panel-body">
              <dl className="nb-kv-grid">
                <div><dt>Bus number</dt><dd>{a.busCode}</dd></div>
                {!demo && <div><dt>Registration</dt><dd>{ownBus?.registrationNumber ?? a.registrationNumber ?? NOT_AVAILABLE}</dd></div>}
                {!demo && <div><dt>Vehicle type</dt><dd>{NOT_AVAILABLE}</dd></div>}
                <div><dt>Seating capacity</dt><dd>{bus ? `${bus.capacity} seats` : NOT_AVAILABLE}</dd></div>
                <div><dt>Assigned driver</dt><dd>{(demo ? ownBus?.driverName : null) ?? user?.fullName ?? NOT_AVAILABLE}</dd></div>
                <div><dt>Assigned route</dt><dd>{a.routeName} <span className="nb-muted">({a.routeCode})</span></dd></div>
                <div><dt>Operational status</dt><dd>{bus ? (bus.status === 'active' ? 'In service' : 'Out of service') : NOT_AVAILABLE}</dd></div>
                <div>
                  <dt>GPS status</dt>
                  <dd>{status ? trackingSentence(status) : 'Loading'}</dd>
                </div>
                <div>
                  <dt>Last location update</dt>
                  <dd>
                    {ownBus?.position ? formatKolkataTime(ownBus.position.receivedAt) : 'No location reported yet'}
                  </dd>
                </div>
                <div>
                  <dt>Current trip</dt>
                  <dd>{d.trip ? `Active since ${formatKolkataTime(d.trip.startedAt)}` : 'No active trip'}</dd>
                </div>
              </dl>
              <AssignmentConfirmation key={a.id} id={a.id} acknowledgedAt={a.acknowledgedAt} refresh={d.reload} />
            </div>
          </section>

          {d.stops.length > 0 && <section className="nb-panel" aria-labelledby="route-review">
            <PanelHead tone="green" icon="route" title="Route preview" id="route-review" />
            <ol className="nb-timeline">
              {d.stops.map((stop, i) => <li key={stop.id} className="nb-timeline-item">
                <span className="nb-timeline-dot" aria-hidden="true" />
                <span className="nb-timeline-name">{stop.name}</span>
                <span className="nb-muted">{i + 1}</span>
              </li>)}
            </ol>
          </section>}

          <div className="nb-tiles nb-tiles-3">
            <Link to={p('/driver/live-location')} className="nb-tile">
              <Icon name="pin" size={26} />
              <span>View Live Location</span>
            </Link>
            <Link to={p('/driver/trips')} className="nb-tile">
              <Icon name="route" size={26} />
              <span>View Assigned Trips</span>
            </Link>
            <button type="button" className="nb-tile" onClick={() => d.openDialog('issue')}>
              <Icon name="alert" size={26} />
              <span>Report Issue</span>
            </button>
          </div>
        </>
      )}
    </section>
  );
}
