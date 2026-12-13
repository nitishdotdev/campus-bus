import { demoBusName } from '../../demo/fixtures';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { type TrackingStatus } from '@campusbus/shared';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { AdminIcon, type AdminIconName } from '../../components/admin/AdminIcons';
import { FleetMap, type FleetRouteStops } from '../../components/admin/FleetMap';
import { useAdminLive } from '../../components/admin/adminContext';
import { AsyncStatus, EmptyState, errText, etaText, relativeText, whenText } from '../../components/admin/adminShared';
import { StatusBadge } from '../../components/StatusBadge';
import { actionLabel } from './Activity';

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

interface ActiveTrip {
  id: number;
  source: string;
  startedAt: string;
  busCode: string;
  routeCode: string | null;
  driverName: string | null;
}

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

function useCampusCounts() {
  const [counts, setCounts] = useState<CountsState>({ state: 'loading' });
  useEffect(() => {
    let active = true;
    const load = () =>
      api<DashboardCounts>('GET', '/api/admin/stats')
        .then((value) => active && setCounts({ state: 'ready', value }))
        .catch(() => active && setCounts({ state: 'unavailable' }));
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  return counts;
}

function CampusTotals({ counts }: { counts: CountsState }) {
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
            {counts.state === 'ready' && counts.value[c.key]}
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
        <div className={counts.value.unassignedDrivers ? 'needs-assignment' : undefined}><dt><Link to={path('/admin/assignments#assign')}>Unassigned active drivers</Link></dt><dd>{counts.value.unassignedDrivers}</dd></div>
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

  const headline = studentVisibleBuses === 0 ? 'Students cannot see any bus yet.'
    : enabledBusesWithoutAssignment > 0 ? 'Some enabled buses have no active driver assignment.'
    : 'Some enabled buses still are not visible to students. Check the assigned drivers and routes.';

  return (
    <section className="admin-panel admin-setup-guide" aria-labelledby="fleet-setup-title">
      <h2 id="fleet-setup-title" className="admin-panel-title">Fleet setup</h2>
      <p role="status">
        {headline} {enabledBuses} enabled bus{enabledBuses === 1 ? '' : 'es'},{' '}
        {enabledBusesWithoutAssignment} without an active assignment, {studentVisibleBuses} visible to students.
      </p>
      <ol>
        <li><Link to={path('/admin/buses')}>Manage buses</Link>: enable each authorised bus.</li>
        <li><Link to={path('/admin/routes')}>Manage routes and stops</Link>: enable the route and add its ordered stops for progress and ETAs.</li>
        <li><Link to={path('/admin/drivers')}>Manage drivers</Link>: enable each authorised driver.</li>
        <li><Link to={path('/admin/assignments#assign')}>Assign a driver</Link> to the bus and route.</li>
        <li>Sign in as a student at this college and confirm the bus appears.</li>
      </ol>
    </section>
  );
}

function Welcome() {
  const demo = useIsDemo();
  const path = usePath();
  const { user } = useAuth();
  const name = user?.fullName?.trim();
  return (
    <section className="admin-banner" aria-labelledby="admin-welcome">
      <div className="admin-banner-copy">
        {!demo && <span className="admin-desk-label"><AdminIcon name="route" size={20} /> Transport operations</span>}
        <h1 id="admin-welcome" className="admin-banner-title">{demo ? 'Fleet overview' : `Welcome, ${name || 'Admin'}!`}</h1>
      </div>
      <nav aria-label="Operations shortcuts" className="admin-desk-links">
        <Link className="admin-btn" to={path('/admin/alerts')}><AdminIcon name="alert" size={18} /> Review incidents</Link>
        <Link className="admin-btn admin-btn-primary" to={path('/admin/assignments#assign')}><AdminIcon name="trip" size={18} /> New assignment</Link>
      </nav>
    </section>
  );
}

/** Fleet map with its bus list. The bus list is the keyboard route to every marker. */
function LiveFleetPanel({ routes }: { routes: FleetRouteStops[] }) {
  const path = usePath();
  const live = useAdminLive();
  const navigate = useNavigate();
  const demo = useIsDemo();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [view, setView] = useState('all');
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const filtered = view !== 'all' || query !== '';
  const visible = filtered ? live.buses.filter(bus => {
    if (view !== 'all' && !bus.tripActive) return false;
    if (view === 'attention' && live.statusOf(bus) === 'LIVE') return false;
    const matches = (value: string | null | undefined) => value?.toLowerCase().includes(query);
    if ([bus.busCode, bus.routeCode, bus.driverName].some(matches)) return true;
    return (demo && matches(demoBusName(bus.busId, bus.busCode))) ||
      routes.some(route => route.routeId === bus.routeId && route.stops.some(stop => matches(stop.name)));
  }) : live.buses;
  const placed = visible.filter(bus => bus.position);
  const idleMatches = filtered ? visible.filter(bus => !bus.position && !bus.tripActive) : [];
  const shownRoutes = new Set(visible.map(bus => bus.routeId));
  function changeFilter(nextView: string, nextSearch: string) {
    setView(nextView);
    setSearch(nextSearch);
    setSelectedId(null);
  }
  const liveLabel = live.connected ? (demo ? 'Simulated' : 'Connected')
    : live.transportConnected ? 'Waiting for snapshot' : live.loaded ? 'Disconnected' : 'Connecting…';
  const running = live.buses.filter(bus => bus.tripActive);
  const exceptions = visible.filter(bus => bus.tripActive).filter(bus => live.statusOf(bus) !== 'LIVE');
  const campus = useApiData<{ campus: { name: string } }>('/api/campus');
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
          <button type="button" className="admin-btn" onClick={() => { if (demo) setSelectedId(null); setFitToken((t) => t + 1); }}>
            <AdminIcon name="locate" size={18} /> Fit fleet
          </button>
        </div>
      </header>

      <div className="admin-campus-chip" role="note">
        <span className="admin-campus-chip-name">{campus.data?.campus.name ?? 'Your college'}</span>
        {live.loaded && <span>{running.filter(bus => live.statusOf(bus) === 'LIVE').length} of {running.length} active trips with {demo ? 'simulated positions' : 'live GPS'}</span>}
      </div>

      <div className="admin-fleet-tools">
        <label>
          <span className="sr-only">Search fleet by bus, route or driver, or by stop</span>
          <input type="search" placeholder="Bus, route, driver or stop" value={search}
            onChange={event => changeFilter(view, event.target.value)} />
        </label>
        <label>
          <span className="sr-only">Filter fleet</span>
          <select value={view} onChange={event => changeFilter(event.target.value, search)}>
            <option value="all">All buses</option>
            <option value="running">Running trips</option>
            <option value="attention">GPS needs review</option>
          </select>
        </label>
        {filtered && <button type="button" className="admin-btn" onClick={() => changeFilter('all', '')}>Reset</button>}
      </div>
      {filtered && live.loaded && (
        <p className="admin-match-count" role="status">
          {visible.length ? `${visible.length} matching · ${placed.length} on map · ${visible.length - placed.length} off map` : 'No buses match. Change the search or reset filters.'}
        </p>
      )}
      {live.loaded && idleMatches.length > 0 && (
        <details className="admin-notice" open={idleMatches.length === 1}>
          <summary>Idle buses · {idleMatches.length}</summary>
          <ul>{idleMatches.map(bus => {
            const name = demo ? demoBusName(bus.busId, bus.busCode) : undefined;
            return (
              <li key={bus.busId}>
                <Link to={path(`/admin/buses?bus=${bus.busId}`)}>{name ? `${name} · ${bus.busCode}` : bus.busCode}</Link>
                {' · No active trip'}
              </li>
            );
          })}</ul>
        </details>
      )}
      {live.loaded && (live.connected || filtered) && exceptions.length > 0 && (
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

      <FleetMap
        buses={visible}
        statusOf={live.statusOf}
        routes={filtered ? routes.filter(route => shownRoutes.has(route.routeId)) : routes}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onOpenDetails={(id) => navigate(path(`/admin/buses?bus=${id}`))}
        fitToken={fitToken}
        label="Live fleet map of campus buses and routes"
      />

      <div className="admin-live-list">
        {(!filtered || placed.length > 0) && <h3 className="admin-subhead">Buses on the map</h3>}
        {!live.loaded && <p className="admin-loading" role="status">Loading positions…</p>}
        {live.loaded && !filtered && placed.length === 0 && <EmptyState>No bus has an accepted GPS fix yet. Buses appear here once a driver's device reports a position.</EmptyState>}
        {placed.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Buses on the map">
          <table className="admin-table">
            <caption className="sr-only">Buses with a reported position</caption>
            <thead>
              <tr>
                <th scope="col">Bus</th>
                <th scope="col">Tracking</th>
                <th scope="col">Last fix</th>
                <th scope="col">Accuracy</th>
                <th scope="col"><span className="sr-only">Select</span></th>
              </tr>
            </thead>
            <tbody>
              {placed.map((b) => {
                const status: TrackingStatus = live.statusOf(b);
                const name = demo ? demoBusName(b.busId, b.busCode) : undefined;
                return (
                  <tr key={b.busId} aria-selected={selectedId === b.busId}>
                    <th scope="row">
                      {name ?? b.busCode}
                      {(name || b.routeCode) && <span className="admin-bus-route">{[name && b.busCode, b.routeCode].filter(Boolean).join(' · ')}</span>}
                    </th>
                    <td><StatusBadge status={status} /></td>
                    <td>{whenText(b.position?.receivedAt)}</td>
                    <td>{b.position ? `±${Math.round(b.position.accuracyM)} m` : '—'}</td>
                    <td>
                      <button type="button" className="admin-btn admin-btn-small" aria-pressed={selectedId === b.busId} onClick={() => setSelectedId(b.busId)}>
                        Select bus {b.busCode}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </section>
  );
}

const ACTIONS: { label: string; to: string; icon: AdminIconName; tone: string }[] = [
  { label: 'Add Bus', to: '/admin/buses?new=1', icon: 'bus', tone: 'tone-yellow' },
  { label: 'Create Route', to: '/admin/routes?new=1', icon: 'route', tone: 'tone-blue' },
  { label: 'Add Driver', to: '/admin/drivers?new=1', icon: 'driver', tone: 'tone-green' },
  { label: 'Assign Driver', to: '/admin/trips#assign', icon: 'trip', tone: 'tone-pink' },
  { label: 'Post Notice', to: '/admin/announcements?new=1', icon: 'megaphone', tone: 'tone-lavender' },
  { label: 'View Reports', to: '/admin/reports', icon: 'chart', tone: 'tone-yellow' }
];

function QuickActions() {
  const demo = useIsDemo();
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
        {ACTIONS.filter(a => !demo || a.to !== '/admin/trips#assign').map((a) => (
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

/** Trips that are running now, joined to the live bus data for status, next stop and ETA. */
function OngoingTrips() {
  const path = usePath();
  const live = useAdminLive();
  const [trips, setTrips] = useState<{ items: ActiveTrip[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const load = () =>
      api<{ items: ActiveTrip[] }>('GET', '/api/admin/trips?status=active&limit=50')
        .then((r) => {
          if (active) {
            setTrips(r);
            setError(null);
          }
        })
        .catch((e) => active && setError(errText(e)));
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  const byCode = useMemo(() => new Map(live.buses.map((b) => [b.busCode, b])), [live.buses]);
  return (
    <section className="admin-panel admin-trips" aria-labelledby="ongoing-trips-title">
      <header className="admin-panel-head tone-green-head">
        <div className="admin-panel-title">
          <AdminIcon name="trip" />
          <h2 id="ongoing-trips-title">Ongoing Trips</h2>
        </div>
        <Link className="admin-view-all" to={path('/admin/trips')}>View All <AdminIcon name="arrow" size={16} /></Link>
      </header>
      <AsyncStatus loading={trips === null && !error} error={error} empty={!!trips && trips.items.length === 0}>
        No trips are running right now.
      </AsyncStatus>
      {trips && trips.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
          <table className="admin-table">
            <caption className="sr-only">Trips running now</caption>
            <thead>
              <tr>
                <th scope="col">Bus</th>
                <th scope="col">Route</th>
                <th scope="col">Driver</th>
                <th scope="col">Status</th>
                <th scope="col">ETA</th>
              </tr>
            </thead>
            <tbody>
              {trips.items.map((t) => {
                const bus = byCode.get(t.busCode);
                return (
                  <tr key={t.id}>
                    <th scope="row">
                      {t.busCode}
                      {t.source === 'simulated' && <span className="admin-badge admin-badge-sim">Simulated</span>}
                    </th>
                    <td>{t.routeCode ?? '—'}</td>
                    <td>{t.driverName ?? '—'}</td>
                    <td>{bus ? <StatusBadge status={live.statusOf(bus)} /> : <span className="admin-muted">Location unknown</span>}</td>
                    <td>{bus ? etaText(bus.etaToNextStopS, bus.etaUncertaintyS) : 'Unavailable'}</td>
                  </tr>
                );
              })}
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
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const load = () =>
      api<{ items: AuditRow[] }>('GET', '/api/admin/audit?limit=6')
        .then((r) => {
          if (active) {
            setRows(r.items);
            setError(null);
          }
        })
        .catch((e) => active && setError(errText(e)));
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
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
  const [routes, setRoutes] = useState<FleetRouteStops[]>([]);
  const [routeError, setRouteError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    let issued = 0;
    const load = () => {
      const request = ++issued;
      return api<{ routes: { id: number; code: string; stops: { name: string; lat: number; lng: number }[] }[] }>('GET', '/api/routes')
        .then((r) => {
          if (active && request === issued) {
            setRouteError(false);
            setRoutes(r.routes.map((x) => ({ routeId: x.id, routeCode: x.code, stops: x.stops.map((s) => ({ name: s.name, lat: s.lat, lng: s.lng })) })));
          }
        })
        .catch(() => {
          if (active && request === issued) setRouteError(true);
        });
    };
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [retry]);
  return (
    <div className="admin-page admin-overview">
      <Welcome />
      <Readiness counts={counts} />
      {routeError && <p className="admin-notice admin-notice-warn" role="status">
        Route lines could not refresh. The map may show older routes.{' '}
        <button type="button" className="admin-btn" onClick={() => setRetry(n => n + 1)}>Retry routes</button>
      </p>}
      <div className="admin-grid-main">
        <LiveFleetPanel routes={routes} />
        <div className="admin-desk-rail">
          <QuickActions />
          {demo ? (
            <details className="demo-inventory">
              <summary>Campus totals</summary>
              <CampusTotals counts={counts} />
            </details>
          ) : <CampusTotals counts={counts} />}
        </div>
      </div>
      <div className="admin-grid-bottom">
        <OngoingTrips />
        <RecentActivity />
      </div>
    </div>
  );
}
