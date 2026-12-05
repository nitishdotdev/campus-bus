import { Link } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { PanelHead, trackingSentence } from '../../components/driver/DriverParts';
import { StatusBadge } from '../../components/StatusBadge';
import { Icon } from '../../components/student/Icons';
import { useAuth } from '../../lib/auth';

const NOT_AVAILABLE = 'Not available';

/** My Bus: the assigned vehicle. Fields the server does not store are shown as Not available. */
export function DriverBusPage() {
  const d = useDriver();
  const live = useLiveRoute();
  const { user } = useAuth();
  const a = d.data?.assignment ?? null;
  const bus = d.data?.bus ?? null;
  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId) ?? null : null;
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

      {a && (
        <>
          <section className="nb-panel" aria-labelledby="bus-facts-heading">
            <PanelHead tone="yellow" icon="bus" title={`Bus ${a.busCode}`} id="bus-facts-heading" right={status ? <StatusBadge status={status} /> : undefined} />
            <div className="nb-panel-body">
              <dl className="nb-kv-grid">
                <div><dt>Bus number</dt><dd>{a.busCode}</dd></div>
                <div><dt>Registration</dt><dd>{NOT_AVAILABLE}</dd></div>
                <div><dt>Vehicle type</dt><dd>{NOT_AVAILABLE}</dd></div>
                <div><dt>Seating capacity</dt><dd>{bus ? `${bus.capacity} seats` : NOT_AVAILABLE}</dd></div>
                <div><dt>Assigned driver</dt><dd>{user?.fullName ?? NOT_AVAILABLE}</dd></div>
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
            </div>
          </section>

          <div className="nb-tiles nb-tiles-3">
            <Link to="/driver/live-location" className="nb-tile">
              <Icon name="pin" size={26} />
              <span>View Live Location</span>
            </Link>
            <Link to="/driver/trips" className="nb-tile">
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
