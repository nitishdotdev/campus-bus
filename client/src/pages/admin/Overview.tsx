import { demoBusName } from '../../demo/fixtures';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useOperationUpdates } from '../../lib/live';
import type { RouteDto } from '../../lib/studentData';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { DepartureBoard, FleetRail } from './FleetRail';
import { AdminIcon, type AdminIconName } from '../../components/admin/AdminIcons';
import { FleetMap, type FleetRouteStops } from '../../components/admin/FleetMap';
import { useAdminLive } from '../../components/admin/adminContext';
import { AsyncStatus, EmptyState, etaText, relativeText } from '../../components/admin/adminShared';
import { StatusBadge } from '../../components/StatusBadge';
import { actionLabel } from './Activity';
import './dispatch.css';

interface FleetSetup {
  enabledBuses: number;
  enabledBusesWithoutAssignment: number;
  studentVisibleBuses: number;
}

interface DashboardCounts {
  buses: number;
  activeBuses: number;
  fleetSetup?: FleetSetup;
  assignedDrivers: number;
  unassignedDrivers: number;
  openIncidents: number;
  activeTrips: number;
  routes: number;
  drivers: number;
  users: number;
}

type CountsState = { state: 'loading' } | { state: 'ready'; value: DashboardCounts } | { state: 'unavailable' };

interface AuditRow {
  id: number;
  action: string;
  entity: string;
  entityId: number | null;
  createdAt: string;
  actorName: string | null;
}

const CARDS: { key: Exclude<keyof DashboardCounts, 'fleetSetup'>; label: string; to: string; icon: AdminIconName; tone: string }[] = [
  { key: 'buses', label: 'Total buses', to: '/admin/buses', icon: 'bus', tone: 'tone-yellow' },
  { key: 'activeTrips', label: 'Active trips', to: '/admin/trips', icon: 'trip', tone: 'tone-blue' },
  { key: 'routes', label: 'Total routes', to: '/admin/routes', icon: 'route', tone: 'tone-green' },
  { key: 'drivers', label: 'Total drivers', to: '/admin/drivers', icon: 'driver', tone: 'tone-pink' },
  { key: 'users', label: 'Total users', to: '/admin/users', icon: 'users', tone: 'tone-lavender' }
];

// Share request ordering, retries and in-flight suppression with the rest of the app.
function useDeskData<T>(path: string, interval: number) {
  const result = useApiData<T>(path);
  const { reload, invalidate } = result;
  useOperationUpdates(path === '/api/routes' ? 'transport' : 'all', invalidate);
  useEffect(() => {
    const refresh = () => { if (!document.hidden && navigator.onLine) reload(); };
    const timer = setInterval(refresh, interval);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [interval, reload]);
  return result;
}

function useCampusCounts(): CountsState {
  const { data, error } = useDeskData<DashboardCounts>('/api/admin/stats', 15_000);
  return error ? { state: 'unavailable' } : data ? { state: 'ready', value: data } : { state: 'loading' };
}

function CampusTotals({ counts }: { counts: CountsState }) {
  const live = useAdminLive();
  const activeTrips = live.buses.filter(bus => bus.tripActive).length;
  const path = usePath();
  return (
    <dl className="stat-row admin-stats" aria-label="Campus totals" aria-busy={counts.state === 'loading'}>
      {CARDS.map((c) => (
        <div className={`card stat admin-stat ${c.tone}`} key={c.key}>
          <dt>
            <Link to={path(c.to)} className="admin-stat-link">
              <AdminIcon name={c.icon} size={30} />
              <span>{c.label}</span>
            </Link>
          </dt>
          <dd className="admin-stat-value">
            {counts.state === 'ready' && (c.key === 'activeTrips' && live.connected && live.loaded ? activeTrips : counts.value[c.key])}
            {counts.state === 'loading' && <span className="fineprint">Loading…</span>}
            {counts.state === 'unavailable' && <span className="fineprint">Unavailable</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Readiness({ counts }: { counts: CountsState }) {
  const path = usePath();
  return (
    <>
    {counts.state === 'unavailable' && <p role="alert" className="admin-notice admin-notice-warn">
      Fleet counts could not be refreshed. Retrying automatically. <Link to={path('/admin/alerts')}>Review incidents</Link>
    </p>}
    {counts.state === 'ready' && (
      <dl className="admin-operations-summary" aria-label="Fleet readiness">
        <div><dt>Active buses</dt><dd>{counts.value.activeBuses}</dd></div>
        <div><dt>Assigned drivers</dt><dd>{counts.value.assignedDrivers}</dd></div>
        <div className={counts.value.unassignedDrivers ? 'needs-assignment' : undefined}><dt>Unassigned active drivers</dt><dd>{counts.value.unassignedDrivers}</dd></div>
        <div className={counts.value.openIncidents ? 'needs-incident-review' : undefined}><dt><Link to={path('/admin/alerts')}>Open incidents</Link></dt><dd>{counts.value.openIncidents}</dd></div>
      </dl>
    )}
    {counts.state === 'ready' && counts.value.fleetSetup && <FleetSetupNotice setup={counts.value.fleetSetup} />}
    </>
  );
}

function FleetSetupNotice({ setup }: { setup: FleetSetup }) {
  const path = usePath();
  const { enabledBuses, enabledBusesWithoutAssignment, studentVisibleBuses } = setup;
  if (enabledBuses > 0 && enabledBusesWithoutAssignment === 0 && studentVisibleBuses === enabledBuses) return null;

  return (
    <section className="admin-panel admin-setup-guide" aria-labelledby="fleet-setup-title">
      <h2 id="fleet-setup-title" className="admin-panel-title">Fleet setup</h2>
      <p role="status">
        {enabledBuses} enabled bus{enabledBuses === 1 ? '' : 'es'},{' '}
        {enabledBusesWithoutAssignment} without an active assignment, {studentVisibleBuses} visible to students.
      </p>
      {(enabledBuses === 0 || studentVisibleBuses === 0) && (
        <nav aria-label="Setup shortcuts">
          {enabledBuses === 0 && <Link to={path('/admin/buses')}>Manage buses</Link>}
          {studentVisibleBuses === 0 && <Link to={path('/admin/routes')}>Manage routes and stops</Link>}
          {studentVisibleBuses === 0 && <Link to={path('/admin/drivers')}>Manage drivers</Link>}
        </nav>
      )}
    </section>
  );
}

function Welcome() {
  const demo = useIsDemo();
  const path = usePath();
  const { user } = useAuth();
  const name = user?.fullName?.trim();
  const campus = useApiData<{ campus: { name: string } }>('/api/campus');
  return (
    <section className="admin-banner" aria-labelledby="admin-welcome">
      <svg className="dispatch-art" viewBox="0 0 130 78" aria-hidden="true" stroke="#111" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
        <path d="M2 66h123M6 33h16M11 41h8M7 50h18" />
        <g transform="rotate(-5 72 42)">
          <rect x="27" y="15" width="86" height="45" rx="8" fill="#ffdb35" />
          <path d="M27 43h86M31 51h58" />
          <path d="M35 23h46v13H35zM89 23h24v13H89z" fill="#a6defe" />
          <path d="M50 24v11M66 24v11M99 24l-7 8" />
          <path d="M106 49h7v6h-7z" fill="white" />
          {[45, 94].map(x => <g key={x}><circle cx={x} cy="59" r="10" fill="#111" /><circle cx={x} cy="59" r="5" fill="white" /></g>)}
        </g>
        <path d="M19 3l3 7 7 2-7 3-3 7-3-7-7-3 7-2z" fill="#fff" />
      </svg>
      <div className="admin-banner-copy">
        <span className="admin-desk-label"><AdminIcon name="route" size={20} /> {campus.data?.campus.name ?? 'Transport operations'}</span>
        <h1 id="admin-welcome" className="admin-banner-title">{demo ? 'Fleet overview' : `Welcome, ${name || 'Admin'}!`}</h1>
      </div>
      <nav aria-label="Operations shortcuts" className="admin-desk-links">
        <Link className="admin-btn" to={path('/admin/alerts')}><AdminIcon name="alert" size={18} /> Review incidents</Link>
        <Link className="admin-btn admin-btn-primary" to={path('/admin/assignments#assign')}><AdminIcon name="trip" size={18} /> {demo ? 'Try a simulated assignment' : 'New assignment'}</Link>
      </nav>
    </section>
  );
}

/** Fleet map with its bus list. The bus list is the keyboard route to every marker. */
function LiveFleetPanel({ routes }: { routes: RouteDto[] }) {
  const mapRoutes = useMemo<FleetRouteStops[]>(() => routes.map(r => ({ routeId: r.id, routeCode: r.code, stops: r.stops })), [routes]);
  const path = usePath();
  const live = useAdminLive();
  const navigate = useNavigate();
  const demo = useIsDemo();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [focusToken, setFocusToken] = useState(0);
  const [followTrip, setFollowTrip] = useState<number | null>(null);
  const [view, setView] = useState('all');
  const [search, setSearch] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  const routeIndex = useMemo(() => new Map(routes.map(route => [route.id, route])), [routes]);
  const query = search.trim().toLowerCase();
  const filtered = view !== 'all' || query !== '' || routeFilter !== '';
  // A lost viewer connection masks GPS quality across the entire fleet.
  // Keep the last known trip list visible without blaming individual drivers.
  const reviewing = view === 'attention' || view === 'weak' || view === 'missing' || view === 'stale';
  const candidates = filtered ? live.buses.filter(bus => {
    if (routeFilter && String(bus.routeId) !== routeFilter) return false;
    if (!demo && !query) return true;
    const matches = (value: string | null | undefined) => value?.toLowerCase().includes(query);
    if ([bus.busCode, bus.routeCode, bus.driverName, bus.registrationNumber].some(matches)) return true;
    const mappedRoute = bus.routeId === null ? undefined : routeIndex.get(bus.routeId);
    return (demo ? matches(demoBusName(bus.busId, bus.busCode)) : matches(mappedRoute?.name)) ||
      mappedRoute?.stops.some(stop => matches(stop.name));
  }) : live.buses;
  const visible = view === 'all' ? candidates : candidates.filter(bus => {
    if ((reviewing || view === 'running' || view === 'live') && !bus.tripActive) return false;
    if (view === 'assigned' && (!bus.driverName || bus.routeId === null)) return false;
    if (view === 'enabled' && bus.busStatus !== 'active') return false;
    if (view === 'disabled' && bus.busStatus !== 'disabled') return false;
    if (view === 'live' && (demo || live.connected) && live.statusOf(bus) !== 'LIVE') return false;
    if (view === 'idle' && bus.tripActive) return false;
    if (view === 'unassigned' && bus.driverName) return false;
    if (reviewing) {
      if (!demo && !live.connected) return true;
      const status = live.statusOf(bus);
      if (status === 'LIVE' || (view === 'weak' && status !== 'DEGRADED') ||
        (view === 'missing' && status !== 'UNKNOWN') || (view === 'stale' && status !== 'STALE')) return false;
    }
    return true;
  });
  const placed = visible.filter(bus => bus.position);
  const shownRoutes = new Set(visible.map(bus => bus.routeId));
  const selected = visible.find(bus => bus.busId === selectedId);
  const follow = followTrip !== null && selected?.tripActive === true && selected.tripId === followTrip;
  const route = routes.find(r => r.id === selected?.routeId);
  function select(id: number | null) {
    if (id !== null) setFocusToken(n => n + 1);
    setFollowTrip(null);
    setSelectedId(id);
  }
  function changeFilter(nextView: string, nextSearch: string) {
    setView(nextView);
    setSearch(nextSearch);
    select(null);
  }
  const liveLabel = live.connected ? (demo ? 'Simulated' : 'Connected')
    : live.transportConnected ? 'Waiting for snapshot' : live.loaded ? 'Disconnected' : 'Connecting…';
  const running = (demo ? live.buses : candidates).filter(bus => bus.tripActive);
  const fleetQuality = !demo && live.connected ? running.reduce((counts, bus) => {
    const status = live.statusOf(bus);
    if (status === 'LIVE' || status === 'DEGRADED' || status === 'UNKNOWN' || status === 'STALE') counts[status]++;
    return counts;
  }, { LIVE: 0, DEGRADED: 0, STALE: 0, UNKNOWN: 0 }) : null;
  const exceptions = visible.filter(bus => bus.tripActive).filter(bus => live.statusOf(bus) !== 'LIVE');
  return (
    <section className="admin-panel admin-live" aria-labelledby="live-fleet-title">
      <header className="admin-panel-head tone-yellow-head">
        <div className="admin-panel-title">
          <AdminIcon name="pin" />
          <h2 id="live-fleet-title">Live Fleet Tracking</h2>
        </div>
        <div className="admin-live-controls">
          <span className={`stat admin-live-pill ${live.connected ? 'is-live' : 'is-paused'}`} role="status">
            <span className="sr-only">Live link: </span>{liveLabel}
          </span>
          {demo && selected?.position && selected.tripActive && selected.tripId !== null && <button className="admin-btn dispatch-follow" type="button" aria-pressed={follow}
            onClick={() => setFollowTrip(follow ? null : selected.tripId)}>
            <AdminIcon name="locate" size={16} />{follow ? 'Stop following' : 'Follow'} {selected.busCode}
          </button>}
          <button type="button" className="admin-btn" onClick={() => { select(null); setFitToken((t) => t + 1); }}>
            <AdminIcon name="locate" size={18} /> Fit fleet
          </button>
        </div>
      </header>

      {fleetQuality && live.loaded && running.length > 0 && (
        <div className="dispatch-quality" role="group" aria-label="Filter matching running trips by GPS quality">
          {([
            ['running', 'Running', running.length],
            ['missing', 'No fix', fleetQuality.UNKNOWN],
            ['stale', 'Stale GPS', fleetQuality.STALE],
            ['weak', 'Weak signal', fleetQuality.DEGRADED]
          ] as const).map(([filter, label, count]) => (
            <button type="button" key={filter} aria-pressed={view === filter}
              data-attention={count > 0 && filter !== 'running'}
              onClick={() => changeFilter(view === filter ? 'all' : filter, search)}>
              <span>{label}</span><strong>{count}</strong>
            </button>
          ))}
        </div>
      )}
      {!demo && live.loaded && !live.connected && !live.error && (
        <p className="admin-notice admin-notice-warn" role="status">
          Reconnecting to dispatch. Showing the last fleet snapshot. GPS quality is unavailable.
        </p>
      )}
      <div className="admin-fleet-tools">
        {live.loaded && (demo || live.connected) && <span className="dispatch-signal">
          <b>{fleetQuality?.LIVE ?? running.filter(bus => live.statusOf(bus) === 'LIVE').length}/{running.length}</b> active trips with {demo ? 'simulated positions' : 'live GPS'}
        </span>}
        <label>
          <span className="sr-only">Search fleet by bus, route or driver, or by stop</span>
          <input type="search" placeholder="Bus, route, driver or stop" value={search}
            onChange={event => changeFilter(view, event.target.value)} />
        </label>
        {!demo && (routes.length > 0 || routeFilter) && <label>
          <span className="sr-only">Filter by route</span>
          <select value={routeFilter} onChange={event => { setRouteFilter(event.target.value); select(null); }}>
            <option value="">All routes</option>
            {routeFilter && !routeIndex.has(Number(routeFilter)) && <option value={routeFilter}>Route unavailable</option>}
            {routes.map(r => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
          </select>
        </label>}
        <label>
          <span className="sr-only">Filter fleet</span>
          <select value={view} onChange={event => changeFilter(event.target.value, search)}>
            <option value="all">All buses</option>
            <option value="running">Running trips</option>
            <option value="attention">GPS needs review</option>
            {!demo && <optgroup label="GPS quality">
              <option value="live">Live GPS</option>
              <option value="missing">No fix</option>
              <option value="stale">Stale GPS</option>
              <option value="weak">Weak signal</option>
            </optgroup>}
            {!demo && <optgroup label="Fleet readiness">
              <option value="assigned">Driver and route assigned</option>
              <option value="enabled">Enabled buses</option>
              <option value="disabled">Disabled buses</option>
            </optgroup>}
            <option value="idle">No active trip</option>
            <option value="unassigned">No driver</option>
          </select>
        </label>
        {filtered && <button type="button" className="admin-btn" onClick={() => { setRouteFilter(''); changeFilter('all', ''); }}>Reset</button>}
      </div>
      {filtered && live.loaded && (!demo && (reviewing || view === 'live') && !live.connected ? (
        <p className="admin-match-count" role="status">GPS filters will resume with live updates.</p>
      ) : (
        <p className="admin-match-count" role="status">
          {visible.length ? `${visible.length} matching · ${placed.length} on map · ${visible.length - placed.length} without GPS` : 'No buses match. Change the search or reset filters.'}
        </p>
      ))}
      {live.loaded && (live.connected || (demo && filtered)) && exceptions.length > 0 && (
        <details className="admin-notice admin-notice-warn">
          <summary>Check GPS · {exceptions.length} {exceptions.length === 1 ? 'bus' : 'buses'}</summary>
          <ul>{exceptions.map(bus => (
            <li key={bus.busId}>
              <Link to={path(`/admin/buses?bus=${bus.busId}`)}>{bus.busCode}</Link> · {bus.driverName ?? 'Unassigned'} · <StatusBadge status={live.statusOf(bus)} />
            </li>
          ))}</ul>
        </details>
      )}
      {live.error && <p className="admin-notice admin-notice-warn" role="status">Live updates are unavailable ({live.error}). Positions refresh when the connection returns.</p>}

      <div className="dispatch-workbench">
        <div className="dispatch-map">
          <FleetMap
            buses={visible}
            statusOf={live.statusOf}
            routes={filtered ? mapRoutes.filter(route => shownRoutes.has(route.routeId)) : mapRoutes}
            focusToken={focusToken}
            follow={follow}
            onStartFollow={() => setFollowTrip(selected?.tripId ?? null)}
            onPauseFollow={() => setFollowTrip(null)}
            nowMs={live.nowMs}
            selectedId={selected?.busId ?? null}
            onSelect={select}
            onOpenDetails={(id) => navigate(path(`/admin/buses?bus=${id}`))}
            fitToken={fitToken}
            label="Live fleet map of campus buses and routes"
          />

          {!live.loaded && <p className="admin-loading" role="status">Loading positions…</p>}
          {live.loaded && !filtered && placed.length === 0 && <EmptyState>No bus has an accepted GPS fix yet. Buses appear once a driver reports a position.</EmptyState>}
        </div>
        <FleetRail buses={visible} selected={selected} route={route} select={select} />
      </div>
    </section>
  );
}

const ACTIONS: { label: string; to: string; icon: AdminIconName; tone: string }[] = [
  { label: 'Add Bus', to: '/admin/buses?new=1', icon: 'bus', tone: 'tone-yellow' },
  { label: 'Create Route', to: '/admin/routes?new=1', icon: 'route', tone: 'tone-blue' },
  { label: 'Add Driver', to: '/admin/drivers?new=1', icon: 'driver', tone: 'tone-green' },
  { label: 'Post Notice', to: '/admin/announcements?new=1', icon: 'megaphone', tone: 'tone-lavender' },
  { label: 'View Reports', to: '/admin/reports', icon: 'chart', tone: 'tone-yellow' }
];

function QuickActions() {
  const path = usePath();
  return (
    <section className="admin-panel admin-quick" aria-labelledby="quick-actions-title">
      <header className="admin-panel-head tone-blue-head">
        <div className="admin-panel-title">
          <AdminIcon name="bolt" />
          <h2 id="quick-actions-title">Quick Actions</h2>
        </div>
      </header>
      <ul className="admin-quick-grid">
        {ACTIONS.map((a) => (
          <li key={a.label}>
            <Link to={path(a.to)} className={`admin-quick-tile ${a.tone}`}>
              <AdminIcon name={a.icon} size={30} />
              <span>{a.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Use the same versioned, college-scoped snapshot as the map. This also avoids
// a second active-trip list lagging starts and completions by a polling interval.
function OngoingTrips() {
  const path = usePath();
  const live = useAdminLive();
  const running = live.buses.filter(bus => bus.tripActive);
  return (
    <section className="admin-panel admin-trips" aria-labelledby="ongoing-trips-title">
      <header className="admin-panel-head tone-green-head">
        <div className="admin-panel-title">
          <AdminIcon name="trip" />
          <h2 id="ongoing-trips-title">Ongoing Trips</h2>
        </div>
        <Link className="admin-view-all" to={path('/admin/trips')}>View All <AdminIcon name="arrow" size={16} /></Link>
      </header>
      <AsyncStatus loading={!live.loaded && !live.error} error={live.error} empty={live.loaded && running.length === 0}>
        No trips are running right now.
      </AsyncStatus>
      {running.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
          <table className="admin-table">
            <caption className="sr-only">Trips running now</caption>
            <thead>
              <tr>
                <th scope="col">Bus</th>
                <th scope="col">Route</th>
                <th scope="col">Driver</th>
                <th scope="col">Status</th>
                <th scope="col">Next stop</th>
                <th scope="col">ETA</th>
              </tr>
            </thead>
            <tbody>
              {running.map(bus => (
                <tr key={bus.busId}>
                  <th scope="row">
                    <Link to={path(`/admin/buses?bus=${bus.busId}`)}>{bus.busCode}</Link>
                    {bus.source === 'simulated' && <span className="admin-badge admin-badge-sim">Simulated</span>}
                  </th>
                  <td>{bus.routeCode ?? '—'}</td>
                  <td>{bus.driverName ?? '—'}</td>
                  <td><StatusBadge status={live.statusOf(bus)} /></td>
                  <td>{bus.completed ? 'Route complete' : bus.nextStopName ?? '—'}</td>
                  <td>{bus.completed ? '—' : etaText(bus.etaToNextStopS, bus.etaUncertaintyS, bus.forecast?.confidence)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Latest administrative actions from the audit log. Metadata is never shown here. */
function RecentActivity() {
  const path = usePath();
  const live = useAdminLive();
  const { data, error } = useDeskData<{ items: AuditRow[] }>('/api/admin/audit?limit=6', 30_000);
  const rows = data?.items ?? null;
  return (
    <section className="admin-panel admin-activity" aria-labelledby="recent-activity-title">
      <header className="admin-panel-head tone-pink-head">
        <div className="admin-panel-title">
          <AdminIcon name="history" />
          <h2 id="recent-activity-title">Recent Activity</h2>
        </div>
        <Link className="admin-view-all" to={path('/admin/activity')}>View All <AdminIcon name="arrow" size={16} /></Link>
      </header>
      <AsyncStatus loading={rows === null && !error} error={error} empty={!!rows && rows.length === 0}>
        No administrative activity has been recorded yet.
      </AsyncStatus>
      {rows && rows.length > 0 && (
        <ol className="admin-activity-list">
          {rows.map((r) => (
            <li key={r.id}>
              <AdminIcon name={r.entity === 'bus' ? 'bus' : r.entity === 'route' ? 'route' : r.entity === 'assignment' ? 'trip' : r.entity === 'announcement' ? 'megaphone' : r.entity === 'incident' ? 'alert' : 'users'} />
              <div className="admin-activity-body">
                <strong>{actionLabel(r.action)}</strong>
                <span className="admin-muted">
                  {r.entity}{r.entityId !== null ? ` #${r.entityId}` : ''} · {r.actorName ?? 'System'}
                </span>
              </div>
              <time dateTime={r.createdAt} className="admin-activity-time">{relativeText(r.createdAt, live.nowMs)}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The administrator dashboard: welcome, campus totals, live fleet, quick actions, trips and activity. */
export function AdminOverview() {
  const demo = useIsDemo();
  const counts = useCampusCounts();
  const { data, error: routeError, reload } = useDeskData<{ routes: RouteDto[] }>('/api/routes', 60_000);
  return (
    <div className="admin-page admin-overview">
      <Welcome />
      <Readiness counts={counts} />
      {routeError && <p className="admin-notice admin-notice-warn" role="status">
        Route lines could not refresh. The map may show older routes.{' '}
        <button type="button" className="admin-btn" onClick={reload}>Retry routes</button>
      </p>}
      <LiveFleetPanel routes={data?.routes ?? []} />
      {demo ? (
        <details className="demo-inventory">
          <summary>Campus totals</summary>
          <CampusTotals counts={counts} />
        </details>
      ) : <CampusTotals counts={counts} />}
      <div className="dispatch-tools">
        {data && <DepartureBoard routes={data.routes} />}
        <QuickActions />
      </div>
      <div className="admin-grid-bottom">
        <OngoingTrips />
        <RecentActivity />
      </div>
    </div>
  );
}
