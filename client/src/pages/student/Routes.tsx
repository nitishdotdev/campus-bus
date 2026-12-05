import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatKolkataTime, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { useLiveBuses } from '../../lib/live';
import { formatEtaMinutes, useEverConnected, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon } from '../../components/student/Icons';
import { LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';

export function StudentRoutesPage() {
  const { routes, routesError } = useStudent();
  return (
    <section className="nb-page" aria-labelledby="routes-title">
      <h1 id="routes-title" className="nb-page-title">Routes &amp; Stops</h1>
      <p className="nb-muted">Choose a route to see its stops and live buses.</p>
      {routesError && <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>}
      {routes === null && !routesError && <p className="nb-loading-line" role="status">Loading routes…</p>}
      {routes?.length === 0 && <p className="nb-empty">No active routes yet.</p>}
      <ul className="nb-card-grid" aria-label="Routes">
        {routes?.map((r) => (
          <li key={r.id} className="nb-card">
            <h2 className="nb-card-title">{r.name}</h2>
            <p className="nb-muted">
              {r.code} · {r.stops.length} stops
            </p>
            {r.stops.length > 0 && (
              <p className="nb-muted">
                From {r.stops[0]!.name} to {r.stops[r.stops.length - 1]!.name}
              </p>
            )}
            <p className="nb-muted">
              {r.schedules.length > 0 ? `Departs ${r.schedules.map((s) => s.departureTime).join(', ')} (IST)` : 'No schedule published'}
            </p>
            <Link className="nb-btn nb-btn-yellow" to={`/student/routes/${r.id}`}>
              View live map<span className="sr-only"> for {r.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function StudentRouteDetailPage() {
  const { id } = useParams();
  const routeId = Number(id);
  const { routes, routesError } = useStudent();
  const route = routes?.find((r) => r.id === routeId) ?? null;

  if (routes === null && !routesError) return <p className="nb-loading-line" role="status">Loading route…</p>;
  if (!route) {
    return (
      <section className="nb-page">
        <h1 className="nb-page-title">Route not found</h1>
        <p>This route is not open to students. <Link to="/student/routes">Back to Routes &amp; Stops</Link></p>
      </section>
    );
  }
  return <RouteDetail route={route} />;
}

function RouteDetail({ route }: { route: RouteDto }) {
  const live = useLiveBuses({ kind: 'route', routeId: route.id });
  const everConnected = useEverConnected(live.connected);
  const buses: MapBus[] = useMemo(
    () =>
      live.buses
        .filter((b) => b.position)
        .map((b) => ({ id: b.busId, label: b.busCode, lat: b.position!.lat, lng: b.position!.lng, status: live.statusOf(b) })),
    // statusOf depends on connection and clock; include them so markers refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live.buses, live.connected, live.nowMs]
  );

  return (
    <section className="nb-page" aria-labelledby="route-title">
      <p><Link to="/student/routes" className="nb-backlink">← All routes</Link></p>
      <h1 id="route-title" className="nb-page-title">{route.name}</h1>
      <div className="nb-route-layout">
        <div className="nb-panel nb-map-panel">
          <header className="nb-panel-head nb-yellow">
            <Icon name="pin" />
            <h2>Live map</h2>
          </header>
          {everConnected && !live.connected && <p className="nb-alert nb-alert-warn" role="status">Live updates paused. Showing the last known positions.</p>}
          {live.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
          <LiveMap stops={route.stops} buses={buses} label={`Live map for ${route.name}`} />
          <p className="nb-fineprint">Route lines join stops in order. They are schematic, not road directions.</p>
        </div>

        <section className="nb-panel" aria-labelledby="buses-heading">
          <header className="nb-panel-head nb-sky">
            <Icon name="bus" />
            <h2 id="buses-heading">Buses on this route</h2>
          </header>
          <div className="nb-panel-body">
            {live.loaded && live.buses.length === 0 && <p className="nb-empty">No bus is assigned to this route.</p>}
            <ul className="nb-bus-list">
              {live.buses.map((b) => (
                <BusRow key={b.busId} bus={b} status={live.statusOf(b)} nowMs={live.nowMs} />
              ))}
            </ul>
            <h3>Stops in order</h3>
            <ol className="nb-stop-list">
              {route.stops.map((s) => (
                <li key={s.position}>{s.name}</li>
              ))}
            </ol>
          </div>
        </section>
      </div>
    </section>
  );
}

export function BusRow({ bus, status, nowMs }: { bus: BusLive; status: TrackingStatus; nowMs: number }) {
  const ageS = bus.position ? Math.max(0, Math.round((nowMs - Date.parse(bus.position.receivedAt)) / 1000)) : null;
  const next = bus.completed ? 'Route complete' : bus.nextStopName ?? 'Next stop unknown';
  return (
    <li className="bus-row nb-bus-row">
      <div className="bus-row-head">
        <strong>{bus.busCode}</strong>
        <StatusBadge status={status} />
      </div>
      <p className="nb-muted">
        {bus.tripActive ? 'Next stop: ' : 'Status: '}
        {bus.tripActive ? next : 'Scheduled'}
      </p>
      {bus.tripActive && <p className="nb-muted">ETA: {formatEtaMinutes(bus.etaToNextStopS, bus.etaUncertaintyS)}</p>}
      <p className="nb-muted">
        {bus.position
          ? `Last update ${formatKolkataTime(bus.position.receivedAt)}${ageS !== null ? ` (${ageS}s ago)` : ''}${status === 'STALE' ? ' · last known position' : ''}`
          : 'Location unknown until the driver sends a first fix.'}
      </p>
    </li>
  );
}
