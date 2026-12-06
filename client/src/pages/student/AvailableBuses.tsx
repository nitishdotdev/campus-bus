import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { formatEtaMinutes, useAccessibleFleet } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon } from '../../components/student/Icons';
import { StatusBadge } from '../../components/StatusBadge';

type TripFilter = 'all' | 'active' | 'scheduled';

export function AvailableBusesPage() {
  const { routes, routesError } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const [query, setQuery] = useState('');
  const [trip, setTrip] = useState<TripFilter>('all');

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fleet.buses.filter((b) => {
      if (trip === 'active' && !b.tripActive) return false;
      if (trip === 'scheduled' && b.tripActive) return false;
      if (q === '') return true;
      return b.busCode.toLowerCase().includes(q) || b.routeName.toLowerCase().includes(q) || (b.registrationNumber?.toLowerCase().includes(q) ?? false);
    });
  }, [fleet.buses, query, trip]);

  const loading = routes === null && !routesError || (routes !== null && !fleet.loaded);

  return (
    <section className="nb-page" aria-labelledby="buses-title">
      <h1 id="buses-title" className="nb-page-title">Available Buses</h1>
      <p className="nb-muted">Buses on routes open to you. Positions update every few seconds while the page is open.</p>

      <div className="nb-toolbar">
        <label className="nb-field">
          <span>Search by bus or route</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. CB-01" />
        </label>
        <label className="nb-field">
          <span>Trip</span>
          <select value={trip} onChange={(e) => setTrip(e.target.value as TripFilter)}>
            <option value="all">All buses</option>
            <option value="active">Trip in progress</option>
            <option value="scheduled">Not on a trip</option>
          </select>
        </label>
      </div>

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Buses could not load: {routesError}</p>}
      {fleet.error && fleet.loaded && !fleet.ok && <p className="nb-alert nb-alert-warn" role="status">Could not refresh bus positions. Showing the last known values.</p>}
      {loading && <p className="nb-loading-line" role="status">Loading buses…</p>}
      {fleet.loaded && fleet.buses.length === 0 && <p className="nb-empty">Your college has no buses to display.</p>}
      {fleet.loaded && fleet.buses.length > 0 && visible.length === 0 && <p className="nb-empty">No buses match these filters.</p>}

      <ul className="nb-card-grid" aria-label="Buses">
        {visible.map((b) => (
          <li key={b.busId} className="nb-card nb-bus-card">
            <div className="nb-bus-card-head">
              <h2 className="nb-card-title">{b.busCode}</h2>
              <StatusBadge status={b.status} />
            </div>
            <dl className="nb-kv">
              <div>
                <dt>Route</dt>
                <dd>{b.routeName}</dd>
              </div>
              <div>
                <dt>Trip</dt>
                <dd>{b.busStatus === 'disabled' ? 'Disabled' : b.tripActive ? 'In progress' : 'Not on a trip'}</dd>
              </div>
              <div><dt>Registration</dt><dd>{b.registrationNumber ?? 'Unpublished'}</dd></div>
              <div><dt>Driver</dt><dd>{b.driverName ?? 'Unassigned'}</dd></div>
              <div><dt>Occupancy</dt><dd>{b.passengerCount ?? 'Unreported'} / {b.capacity ?? 'Unknown'}</dd></div>
              <div><dt>Speed</dt><dd>{b.status === 'LIVE' && b.position?.speedMps != null ? `${Math.round(b.position.speedMps * 3.6)} km/h` : 'Unavailable'}</dd></div>
              <div>
                <dt>Next stop</dt>
                <dd>{b.tripActive ? (b.completed ? 'Route complete' : b.nextStopName ?? 'Unknown') : '—'}</dd>
              </div>
              <div>
                <dt>ETA</dt>
                <dd>{b.tripActive ? formatEtaMinutes(b.etaToNextStopS, b.etaUncertaintyS) : 'Available when a trip starts'}</dd>
              </div>
              <div>
                <dt>Last GPS fix</dt>
                <dd>{b.position ? formatKolkataTime(b.position.receivedAt) : 'No fix yet'}</dd>
              </div>
            </dl>
            {routes?.find((route) => route.id === b.routeId)?.stops.length ? (
              <ol className="nb-trip-route" aria-label={`Stops for ${b.busCode}`}>
                {routes.find((route) => route.id === b.routeId)?.stops.map((stop) => <li key={stop.position}>{stop.name}</li>)}
              </ol>
            ) : null}
            <div className="nb-card-actions">
              {b.tripActive && b.status === 'LIVE' && b.tripId && (
                <Link className="nb-btn" to={`/student/chat?trip=${b.tripId}`}>Open Bus Chat</Link>
              )}
              {b.routeId !== null && (
                <Link className="nb-btn nb-btn-yellow" to={`/student?route=${b.routeId}&bus=${b.busId}#live-panel`}>
                  <Icon name="pin" size={18} /> View Live Map &amp; Details
                </Link>
              )}
              {b.routeId !== null && (
                <Link className="nb-btn" to={`/student/routes/${b.routeId}`}>
                  View route <span className="sr-only">for {b.routeName}</span>
                </Link>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
