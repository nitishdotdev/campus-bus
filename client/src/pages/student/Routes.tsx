import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { formatKolkataTime, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useLiveBuses } from '../../lib/live';
import { etaLabel, useEverConnected, type BoardingPreference, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon } from '../../components/student/Icons';
import { confirmedMapBus, LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';
import { useIsDemo, usePath } from '../../lib/rolePath';

export function StudentRoutesPage() {
  const p = usePath();
  const demo = useIsDemo();
  const { routes, routesError, savedRoutes, savedRoutesError, savingRoute, toggleSavedRoute } = useStudent();
  const visible = routes?.filter((route) => savedRoutes?.includes(route.id));
  return (
    <section className="nb-page" aria-labelledby="routes-title">
      <h1 id="routes-title" className="nb-page-title">Saved Routes</h1>
      {!demo && <div className="nb-page-head">
        <span>Your favourite routes, ready when you need them.</span>
        <Link className="nb-journey-jump" to={p('/student/buses')}><Icon name="bus" /> Browse available buses →</Link>
      </div>}

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>}
      {routes === null && !routesError && <p className="nb-loading-line" role="status">Loading routes…</p>}
      {savedRoutesError && <p className="nb-alert nb-alert-error" role="alert">{savedRoutesError}</p>}
      {savedRoutes === null && !savedRoutesError && <p role="status">Loading saved routes…</p>}
      {savedRoutes && visible?.length === 0 && <p className="nb-empty">No active saved routes. Open a route from <Link to={p('/student/buses')}>Available Buses</Link> to save it.</p>}
      <ul className="nb-card-grid" aria-label="Routes">
        {visible?.map((r) => (
          <li key={r.id} className="nb-card">
            <div className="nb-route-actions">
              {!demo && <Icon name="route" />}
              <h2 className="nb-card-title">{r.name}</h2>
              {!demo && <button type="button" className="nb-btn" aria-pressed="true"
                aria-label={`Remove saved route ${r.name}`} disabled={savingRoute !== null}
                onClick={() => void toggleSavedRoute(r.id)}>✓ Saved</button>}
            </div>
            <div className="nb-route-strip">
              <strong>{r.code}</strong>
              {r.stops.length > 0 && <strong>{r.stops[0]!.name}</strong>}
              <span>{r.stops.length} stops</span>
              {r.stops.length > 0 && <strong>{r.stops.at(-1)!.name}</strong>}
              <span><Icon name="calendar" /> {r.schedules.length > 0
                ? `Departs ${r.schedules.map((s) => s.departureTime).join(', ')} (IST)`
                : 'No schedule published'}</span>
            </div>
            <div className="nb-route-actions">
              <Link className="nb-btn nb-btn-yellow" to={p(`/student/routes/${r.id}`)}>
                View live map<span className="sr-only"> for {r.name}</span>
              </Link>
              {r.schedules.length > 0 && <Link className="nb-journey-jump" to={p(`/student/schedules?route=${r.id}`)}>Timetable</Link>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function StudentRouteDetailPage() {
  const p = usePath();
  const { id } = useParams();
  const routeId = Number(id);
  const { routes, routesError } = useStudent();
  const route = routes?.find((r) => r.id === routeId) ?? null;

  if (routes === null && !routesError) return <p className="nb-loading-line" role="status">Loading route…</p>;
  if (!route && routesError) {
    return (
      <section className="nb-page">
        <h1 className="nb-page-title">Route unavailable</h1>
        <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>
        <Link to={p('/student/routes')}>Back to Saved Routes</Link>
      </section>
    );
  }
  if (!route) {
    return (
      <section className="nb-page">
        <h1 className="nb-page-title">Route not found</h1>
        <p>This route is not open to students. <Link to={p('/student/routes')}>Back to Saved Routes</Link></p>
      </section>
    );
  }
  return <RouteDetail key={route.id} route={route} />;
}

function RouteDetail({ route }: { route: RouteDto }) {
  const p = usePath();
  const navigate = useNavigate();
  const preferences = useApiData<BoardingPreference>('/api/boarding-preference');
  const preferred = preferences.data?.preference;
  const boarding = preferred?.routeId === route.id ? route.stops.find(stop => stop.id === preferred.stopId) : undefined;
  const { routeCache } = useStudent();
  const live = useLiveBuses({ kind: 'route', routeId: route.id, hideDisabled: true, routeCache });
  const everConnected = useEverConnected(live.connected);
  const demo = useIsDemo();
  const buses: MapBus[] = useMemo(
    () => !demo ? live.buses.flatMap(bus => confirmedMapBus(bus, live.statusOf(bus)) ?? []) :
      live.buses
        .filter((b) => b.position)
        .map((b) => ({ id: b.busId, label: b.busCode, lat: b.position!.lat, lng: b.position!.lng, status: live.statusOf(b) })),
    // statusOf depends on connection and clock; include them so markers refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [demo, live.buses, live.connected, live.nowMs]
  );

  return (
    <section className="nb-page" aria-labelledby="route-title">
      <p><Link to={p('/student/routes')} className="nb-backlink">← Saved Routes</Link></p>
      <h1 id="route-title" className="nb-page-title">{route.name}</h1>
      <div className="nb-route-actions">
        {route.schedules.length > 0 && <Link className="nb-journey-jump" to={p(`/student/schedules?route=${route.id}`)}>Timetable</Link>}
        <SaveRouteButton routeId={route.id} />
        <Link className="nb-btn nb-btn-yellow" to={p(`/student?route=${route.id}#live-panel`)}>Track this route →</Link>
      </div>
      <BoardingForm route={route} preferences={preferences} />
      <div className="nb-route-layout">
        <div className="nb-panel nb-map-panel">
          <header className="nb-panel-head nb-yellow">
            <Icon name="pin" />
            <h2>Live map</h2>
          </header>
          {(everConnected || live.loaded && live.buses.length > 0) && !live.connected && <p className="nb-alert nb-alert-warn" role="status">Live updates paused. Showing the last known positions.</p>}
          {live.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
          <LiveMap recenterControl stops={route.stops} buses={buses} label={`Live map for ${route.name}`}
            operationalTracking={!demo} trackingTargetId={buses.find(bus => bus.status === "LIVE")?.id ?? buses[0]?.id}
            boardingPosition={boarding?.position}
            onSelect={id => navigate(p(`/student?route=${route.id}&bus=${id}#live-panel`))} />
        </div>

        <section className="nb-panel" aria-labelledby="buses-heading">
          <header className="nb-panel-head nb-sky">
            <Icon name="bus" />
            <h2 id="buses-heading">Buses on this route</h2>
          </header>
          <div className="nb-panel-body">
            {!live.loaded && !live.error && <p role="status">Loading buses…</p>}
            {live.loaded && !live.error && live.buses.length === 0 && <p className="nb-empty">No bus is assigned to this route.</p>}
            <ul className="nb-bus-list">
              {live.buses.map((b) => (
                <BusRow key={b.busId} bus={b} status={live.statusOf(b)} nowMs={live.nowMs} />
              ))}
            </ul>
            <h3>Stops in order</h3>
            <ol className="nb-stop-list">
              {route.stops.map((s) => (
                <li key={s.position}>{s.name}{s.id === boarding?.id && <strong className="nb-boarding-label">Your boarding stop</strong>}</li>
              ))}
            </ol>
          </div>
        </section>
      </div>
    </section>
  );
}

export function BusRow({ bus, status, nowMs }: { bus: BusLive; status: TrackingStatus; nowMs: number }) {
  const p = usePath();
  const ageS = bus.position ? Math.max(0, Math.round((nowMs - Date.parse(bus.position.recordedAt)) / 1000)) : null;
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
      {bus.tripActive && <p className="nb-muted">ETA: {etaLabel(bus, status)}</p>}
      <p className="nb-muted">
        {bus.position
          ? `Last update ${formatKolkataTime(bus.position.recordedAt)}${ageS !== null ? ` (${ageS}s ago)` : ''}${status === 'STALE' ? ' · last known position' : ''}`
          : 'Location unknown until the driver sends a first fix.'}
      </p>
      {bus.routeId && <Link className="nb-journey-jump" to={p(`/student?route=${bus.routeId}&bus=${bus.busId}#live-panel`)}>Track {bus.busCode} →</Link>}
    </li>
  );
}

function SaveRouteButton({ routeId }: { routeId: number }) {
  const { savedRoutes, savedRoutesError, savingRoute, toggleSavedRoute } = useStudent();
  const active = savedRoutes?.includes(routeId) ?? false;
  return (
    <div>
      <button type="button" className="nb-btn" aria-pressed={active} disabled={!savedRoutes || savingRoute !== null}
        onClick={() => void toggleSavedRoute(routeId)}>
        {savingRoute === routeId ? 'Saving…' : active ? 'Remove saved route' : 'Save route'}
      </button>
      {savedRoutesError && <p role="alert">{savedRoutesError}</p>}
    </div>
  );
}

function BoardingForm({ route, preferences }: { route: RouteDto; preferences: ReturnType<typeof useApiData<BoardingPreference>> }) {
  const [stop, setStop] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = preferences.data?.preference;
  const preferred = current?.routeId === route.id;
  const chosen = stop ?? (preferred && current.stopId !== null ? String(current.stopId) : '');
  async function update(remove: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (remove) await api('DELETE', '/api/boarding-preference');
      else await api('PUT', '/api/boarding-preference', { routeId: route.id, stopId: chosen ? Number(chosen) : null });
      preferences.setData({ preference: remove ? null : { routeId: route.id, stopId: chosen ? Number(chosen) : null } });
      setStop(null);
      setMessage(remove ? 'Boarding preference cleared.' : 'Boarding preference saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update boarding preference.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="nb-toolbar nb-boarding-form" onSubmit={(event) => { event.preventDefault(); void update(false); }}>
      <label className="nb-field">
        <span>Preferred boarding stop</span>
        <select value={chosen} disabled={busy} onChange={(event) => { setStop(event.target.value); setMessage(''); }}>
          <option value="">No specific stop</option>
          {route.stops.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <button className="nb-btn" type="submit" disabled={busy || !preferences.data}>Set as preferred route</button>
      {preferred && <button className="nb-btn" type="button" disabled={busy} onClick={() => void update(true)}>Clear preference</button>}
      {message && <p role="status">{message}</p>}
      {preferences.error && <p role="alert">{preferences.error} <button className="nb-btn" type="button" onClick={preferences.reload}>Retry</button></p>}
    </form>
  );
}
