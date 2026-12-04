import { Link, useParams } from 'react-router-dom';
import { useMemo } from 'react';
import { formatKolkataTime, STATUS_LABEL, type TrackingStatus } from '@campusbus/shared';
import { Shell } from '../components/Shell';
import { StatusBadge } from '../components/StatusBadge';
import { LiveMap, type MapBus } from '../components/LiveMap';
import { useLiveBuses } from '../lib/live';
import { useApiData } from '../lib/useApiData';
import type { BusLive } from '@campusbus/shared';

interface RouteDto {
  id: number;
  code: string;
  name: string;
  stops: { position: number; name: string; lat: number; lng: number }[];
  schedules: { id: number; departureTime: string; days: number[] }[];
}

const NAV = [
  { to: '/student', label: 'Routes' },
  { to: '/student/announcements', label: 'Alerts' }
];

export function StudentHome() {
  const routes = useApiData<{ routes: RouteDto[] }>('/api/routes');
  return (
    <Shell title="Routes" nav={NAV}>
      {routes.loading && !routes.data && <p role="status">Loading routes…</p>}
      {routes.error && <p className="alert alert-error" role="alert">{routes.error}</p>}
      {routes.data && routes.data.routes.length === 0 && <p className="empty">No active routes yet.</p>}
      <ul className="grid-cards" aria-label="Routes">
        {routes.data?.routes.map((r) => (
          <li key={r.id} className="card">
            <h2 className="card-title">{r.name}</h2>
            <p className="muted">{r.code} · {r.stops.length} stops</p>
            <p className="muted">
              {r.schedules.length > 0 ? `Departs ${r.schedules.map((s) => s.departureTime).join(', ')}` : 'No schedule published'}
            </p>
            <Link className="btn btn-primary" to={`/student/routes/${r.id}`}>View live map<span className="sr-only"> for {r.name}</span></Link>
          </li>
        ))}
      </ul>
      <p className="fineprint">Schedules are shown in India Standard Time (Asia/Kolkata). CampusBus does not collect your location.</p>
    </Shell>
  );
}

export function RouteDetail() {
  const { id } = useParams();
  const routeId = Number(id);
  const route = useApiData<{ route: RouteDto }>(`/api/routes/${routeId}`);
  const live = useLiveBuses({ kind: 'route', routeId });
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
    <Shell title={route.data?.route.name ?? 'Route'} nav={NAV}>
      <p><Link to="/student">← All routes</Link></p>
      {route.error && <p className="alert alert-error" role="alert">{route.error}</p>}
      <div className="route-layout">
        <div className="map-panel">
          <LiveMap stops={route.data?.route.stops ?? []} buses={buses} label={`Live map for ${route.data?.route.name ?? 'route'}`} />
          <p className="fineprint">Route lines join stops in order. They are schematic, not road directions.</p>
        </div>
        <section aria-labelledby="buses-heading" className="card">
          <h2 id="buses-heading">Buses</h2>
          {!live.connected && <p className="alert alert-warn" role="status">Live updates paused. Showing the last known positions.</p>}
          {live.loaded && live.buses.length === 0 && <p className="empty">No bus is assigned to this route.</p>}
          <ul className="bus-list">
            {live.buses.map((b) => (
              <BusRow key={b.busId} bus={b} status={live.statusOf(b)} nowMs={live.nowMs} />
            ))}
          </ul>
          <h2>Stops</h2>
          <ol className="stop-list">
            {route.data?.route.stops.map((s) => (
              <li key={s.position}>{s.name}</li>
            ))}
          </ol>
        </section>
      </div>
    </Shell>
  );
}

function BusRow({ bus, status, nowMs }: { bus: BusLive; status: TrackingStatus; nowMs: number }) {
  const ageS = bus.position ? Math.max(0, Math.round((nowMs - Date.parse(bus.position.receivedAt)) / 1000)) : null;
  const next = bus.completed ? 'Route complete' : bus.nextStopName ?? 'Next stop unknown';
  const eta =
    bus.etaToNextStopS !== null
      ? `About ${Math.max(1, Math.round(bus.etaToNextStopS / 60))} min (±${Math.max(1, Math.round((bus.etaUncertaintyS ?? 0) / 60))} min)`
      : 'ETA unavailable';
  return (
    <li className="bus-row">
      <div className="bus-row-head">
        <strong>{bus.busCode}</strong>
        <StatusBadge status={status} />
      </div>
      <p className="muted">
        {bus.tripActive ? 'Next stop: ' : 'Status: '}
        {bus.tripActive ? next : STATUS_LABEL.SCHEDULED}
      </p>
      {bus.tripActive && <p className="muted">{eta}</p>}
      <p className="muted">
        {bus.position
          ? `Last update ${formatKolkataTime(bus.position.receivedAt)}${ageS !== null ? ` (${ageS}s ago)` : ''}${status === 'STALE' ? ' · last known position' : ''}`
          : 'Location unknown until the driver sends a first fix.'}
      </p>
    </li>
  );
}

export function StudentAnnouncements() {
  const items = useApiData<{ items: { id: number; title: string; body: string; severity: string; createdAt: string }[] }>('/api/announcements');
  return (
    <Shell title="Alerts and announcements" nav={NAV}>
      {items.error && <p className="alert alert-error" role="alert">{items.error}</p>}
      {items.data && items.data.items.length === 0 && <p className="empty">Nothing posted.</p>}
      <ul className="stack">
        {items.data?.items.map((a) => (
          <li key={a.id} className={`card ${a.severity === 'alert' ? 'card-alert' : ''}`}>
            <h2 className="card-title">{a.title}</h2>
            <p>{a.body}</p>
            <p className="muted"><time dateTime={a.createdAt}>{formatKolkataTime(a.createdAt)}</time></p>
          </li>
        ))}
      </ul>
    </Shell>
  );
}
