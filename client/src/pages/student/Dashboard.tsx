import { TransportNotifications } from '../../components/student/TransportNotifications';
import { ServiceNoticesList, useServiceNotices } from '../../components/ServiceNotices';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { formatKolkataTime, haversineMeters, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useLiveBuses } from '../../lib/live';
import { formatEtaMinutes, ISO_DAY_SHORT, nextDeparture, useAccessibleFleet, useEverConnected, type BoardingPreference, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { BannerArt, Icon, type IconName } from '../../components/student/Icons';
import { LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';

export function StudentDashboard() {
  const { user } = useAuth();
  const { routes, routesError, announcements, announcementsError, unreadCount, isRead, markRead } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const savedRoutes = useApiData<{ routeIds: number[] }>('/api/saved-routes');
  const service = useServiceNotices();
  const savedPreference = useApiData<BoardingPreference>('/api/boarding-preference');
  const preference = savedPreference.data?.preference;
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const routeList = routes ?? [];

  // "Track Bus Live" links to #live-panel; scroll there when the hash is set on this page.
  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [location.hash, routes]);

  const requestedRoute = Number(params.get('route'));
  const preferredRoute = routeList.find((route) => route.id === preference?.routeId);
  const preferredStop = preferredRoute?.stops.find((stop) => stop.id === preference?.stopId);
  const preferredBuses = fleet.buses.filter((bus) => bus.routeId === preferredRoute?.id);
  const preferredBus = preferredBuses.find((bus) => bus.tripActive && bus.status === 'LIVE')
    ?? preferredBuses.find((bus) => bus.tripActive) ?? preferredBuses[0];
  const activeRoute = requestedRoute ? routeList.find((r) => r.id === requestedRoute) ?? null
    : preferredRoute ?? routeList[0] ?? null;
  const initialBusId = Number(params.get('bus')) || null;

  const savedRouteList = routeList.filter((route) => savedRoutes.data?.routeIds.includes(route.id));
  const relevant = preferredRoute ? [preferredRoute] : savedRouteList.length ? savedRouteList : routeList;
  const upcoming = nextDeparture(relevant, Date.now(), (scheduleId, date) => Boolean(
    service.data?.notices.some((notice) => notice.scheduleId === scheduleId && notice.serviceDate === date && notice.status === 'cancelled')
  ));
  const activeBuses = fleet.buses.filter((b) => b.status === 'LIVE').length;

  const routesState = routesError || service.error ? 'unavailable' : routes === null || !service.data ? 'loading' : 'ready';
  const fleetState = !fleet.loaded ? 'loading' : fleet.ok ? 'ready' : 'unavailable';
  const updatesState = announcementsError ? 'unavailable' : announcements === null ? 'loading' : 'ready';

  return (
    <div className="nb-dashboard">
      <h1 className="sr-only">Dashboard</h1>
      <ServiceNoticesList source={service} />

      <section className="nb-welcome" aria-labelledby="welcome-heading">
        <div className="nb-welcome-text">
          <h2 id="welcome-heading">Welcome, {user?.fullName}! <span aria-hidden="true">👋</span></h2>
          <p>Track campus buses live, check the next stop and ETA, and stay updated.</p>
        </div>
        <BannerArt />
      </section>

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>}

      <section className="nb-stats" aria-label="Service summary">
        <StatCard
          tone="yellow"
          icon="bus"
          label="Live Buses"
          hint="Buses reporting fresh GPS"
          to="/student/buses?trip=live"
          state={fleetState}
          value={activeBuses}
        />
        <StatCard
          tone="blue"
          icon="route"
          label="Available Buses"
          hint="Buses available to your college"
          to="/student/buses"
          state={fleetState}
          value={fleet.buses.filter((bus) => bus.busStatus !== 'disabled').length}
        />
        <StatCard
          tone="green"
          icon="calendar"
          label="Next Departure"
          hint={upcoming ? `${upcoming.route.name} · ${upcoming.offset === 0 ? 'Today' : ISO_DAY_SHORT[upcoming.weekday - 1]}` : 'Published timetable (IST)'}
          to="/student/schedules"
          state={routesState}
          value={upcoming?.schedule.departureTime ?? 'None'}
        />
        <StatCard
          tone="pink"
          icon="bell"
          label="Unread Updates"
          hint="Announcements you have not read"
          to="/student/announcements"
          state={updatesState}
          value={unreadCount}
        />
      </section>

      {routes !== null && routeList.length === 0 && <p className="nb-empty">No active routes are open to students yet.</p>}

      <section className="nb-card" aria-labelledby="my-bus-heading">
        <h2 id="my-bus-heading">My Bus</h2>
        {savedPreference.error && <p role="alert">{savedPreference.error}</p>}
        {preferredRoute ? (
          <>
            <p>{preferredRoute.name}{preferredStop ? ` · Boarding at ${preferredStop.name}` : ''}</p>
            {preferredBus ? (
              <Link className="nb-btn" to={`/student?route=${preferredRoute.id}&bus=${preferredBus.busId}#live-panel`}>
                View {preferredBus.busCode}
              </Link>
            ) : !fleet.loaded ? <p role="status">Checking the assigned bus…</p>
              : !fleet.ok ? <p role="status">The assigned bus could not be confirmed.</p>
                : <p>No bus is assigned to this route.</p>}
          </>
        ) : savedPreference.data && <Link to="/student/buses">Choose a preferred route from Available Buses</Link>}
      </section>
      {requestedRoute > 0 && routes && !activeRoute && <p role="status">The selected route is no longer available.</p>}

      {activeRoute && (
        <div className="nb-dash-grid">
          <LiveRoutePanel key={`${activeRoute.id}:${initialBusId}`} route={activeRoute} boardingStopId={activeRoute.id === preferredRoute?.id ? preferredStop?.id : undefined} routes={routeList} initialBusId={initialBusId} onRouteChange={(id) => setParams({ route: String(id) })} />
        </div>
      )}

      <TransportNotifications />
      <div className="nb-dash-grid nb-dash-grid-2 nb-student-secondary">
        <section className="nb-panel" aria-labelledby="actions-heading">
          <header className="nb-panel-head nb-sky">
            <Icon name="zap" />
            <h2 id="actions-heading">Quick Actions</h2>
          </header>
          <div className="nb-tiles">
            <QuickTile to="/student/schedules" icon="calendar" label="View Schedules" />
            <QuickTile to="/student/routes" icon="pin" label="Saved Routes" />
            <QuickTile to="/student/chat" icon="bell" label="Bus Chat" />
            <QuickTile to="/student/buses" icon="bus" label="Available Buses" />
          </div>
        </section>

        <section className="nb-panel" aria-labelledby="announcements-heading">
          <header className="nb-panel-head nb-pink">
            <Icon name="megaphone" />
            <h2 id="announcements-heading">Latest Announcements</h2>
            <Link to="/student/announcements" className="nb-viewall">View All <span aria-hidden="true">→</span></Link>
          </header>
          {announcementsError && announcements === null && <p className="nb-alert nb-alert-error" role="alert">{announcementsError}</p>}
          {announcements === null && !announcementsError && <p className="nb-loading-line" role="status">Loading announcements…</p>}
          {announcements !== null && announcements.length === 0 && <p className="nb-empty">No announcements right now.</p>}
          <ul className="nb-announce-list">
            {announcements?.slice(0, 3).map((a) => {
              const read = isRead(a.id);
              return (
                <li key={a.id} className={`nb-announce${read ? '' : ' unread'}`}>
                  <div className="nb-announce-head">
                    <h3>
                      {!read && <span className="nb-dot" aria-hidden="true" />}
                      {a.title}
                      {!read && <span className="sr-only"> (unread)</span>}
                    </h3>
                    <time dateTime={a.createdAt} className="nb-muted">{formatKolkataTime(a.createdAt)}</time>
                  </div>
                  <p className="nb-clamp">{a.body}</p>
                  {!read && (
                    <button type="button" className="nb-link-btn" onClick={() => markRead([a.id])}>Mark as read</button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}

function LiveRoutePanel({
  route,
  routes,
  initialBusId,
  boardingStopId,
  onRouteChange
}: {
  route: RouteDto;
  routes: RouteDto[];
  initialBusId: number | null;
  boardingStopId?: number;
  onRouteChange: (id: number) => void;
}) {
  const live = useLiveBuses({ kind: 'route', routeId: route.id });
  const everConnected = useEverConnected(live.connected);
  const [chosenId, setChosenId] = useState<number | null>(initialBusId);
  const buses = live.buses;
  // Fall back to the first bus with a trip in progress, then the first bus on the route.
  const selected: BusLive | null =
    chosenId === null ? buses.find((b) => b.tripActive && b.position) ?? buses[0] ?? null
      : buses.find((b) => b.busId === chosenId) ?? null;

  const mapBuses: MapBus[] = useMemo(
    () =>
      buses
        .filter((b) => b.position)
        .map((b) => ({ id: b.busId, label: b.busCode, lat: b.position!.lat, lng: b.position!.lng, status: live.statusOf(b) })),
    // statusOf depends on connection and clock; include them so markers refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buses, live.connected, live.nowMs]
  );

  return (
    <>
      <section id="live-panel" className="nb-panel nb-map-panel" aria-labelledby="live-heading">
        <header className="nb-panel-head nb-yellow">
          <Icon name="pin" />
          <h2 id="live-heading">Live Bus Tracking</h2>
          <span className={`nb-conn ${live.connected ? 'on' : 'off'}`} role="status">
            {live.connected ? 'Connected' : 'Reconnecting…'}
          </span>
        </header>
        <div className="nb-map-toolbar">
          <label className="nb-select-label">
            <span>Route</span>
            <select value={route.id} onChange={(e) => onRouteChange(Number(e.target.value))}>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
        </div>
        {everConnected && !live.connected && <p className="nb-alert nb-alert-warn" role="status">Live updates paused. Positions shown are the last known.</p>}
        {live.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
        <LiveMap
          stops={route.stops}
          buses={mapBuses}
          label={`Live map for ${route.name}`}
          selectedId={selected?.busId ?? null}
          onSelect={setChosenId}
          recenterControl
          trackingControls
        />
        <p className="nb-fineprint">Route lines join stops in order. They are schematic, not road directions.</p>
      </section>

      <TrackedBusPanel
        route={route}
        boardingStopId={boardingStopId}
        buses={buses}
        selected={selected}
        loaded={live.loaded}
        error={live.error}
        statusOf={live.statusOf}
        nowMs={live.nowMs}
        onPick={setChosenId}
      />
    </>
  );
}

function TrackedBusPanel({
  route,
  boardingStopId,
  buses,
  selected,
  loaded,
  error,
  statusOf,
  nowMs,
  onPick
}: {
  route: RouteDto;
  boardingStopId?: number;
  buses: BusLive[];
  selected: BusLive | null;
  loaded: boolean;
  error: string | null;
  statusOf: (b: BusLive) => TrackingStatus;
  nowMs: number;
  onPick: (id: number) => void;
}) {
  return (
    <section className="nb-panel nb-tracked" aria-labelledby="tracked-heading">
      <header className="nb-panel-head nb-yellow">
        <Icon name="bus" />
        <h2 id="tracked-heading">Tracked Bus</h2>
      </header>
      {!loaded && !error && <p className="nb-loading-line" role="status">Loading buses…</p>}
      {!selected && error && <p className="nb-empty">Bus details could not be confirmed.</p>}
      {loaded && !error && !selected && <p className="nb-empty">{buses.length ? 'The selected bus is no longer on this route.' : `No bus is assigned to ${route.name} yet.`}</p>}
      {selected && (
        <div className="nb-tracked-body">
          {buses.length > 1 && (
            <label className="nb-select-label">
              <span>Bus</span>
              <select value={selected.busId} onChange={(e) => onPick(Number(e.target.value))}>
                {buses.map((b) => (
                  <option key={b.busId} value={b.busId}>{b.busCode}</option>
                ))}
              </select>
            </label>
          )}
          <div className="nb-tracked-head">
            <p className="nb-bus-code">{selected.busCode}</p>
            <StatusBadge status={statusOf(selected)} />
          </div>
          <p className="nb-muted nb-status-sentence">{statusSentence(selected, statusOf(selected))}</p>
          <dl className="nb-facts">
            <div>
              <dt><Icon name="pin" size={18} /> Next stop</dt>
              <dd>{selected.completed ? 'Route complete' : selected.tripActive ? selected.nextStopName ?? 'Unknown' : 'Not started'}</dd>
            </div>
            <div>
              <dt><Icon name="clock" size={18} /> ETA</dt>
              <dd>{selected.tripActive ? (statusOf(selected) === 'LIVE' || statusOf(selected) === 'DEGRADED' ? formatEtaMinutes(selected.etaToNextStopS, selected.etaUncertaintyS) : 'Unavailable') : 'Available when a trip starts'}</dd>
            </div>
            <div>
              <dt><Icon name="check" size={18} /> Last update</dt>
              <dd>
                {selected.position
                  ? `${formatKolkataTime(selected.position.receivedAt)} (${Math.max(0, Math.round((nowMs - Date.parse(selected.position.receivedAt)) / 1000))}s ago)`
                  : 'No location reported yet'}
              </dd>
            </div>
          </dl>
          {selected.tripActive && selected.tripId && statusOf(selected) === 'LIVE' && (
            <Link className="nb-btn" to={`/student/chat?trip=${selected.tripId}`}>Open Bus Chat</Link>
          )}
          <h3>Route stop timeline</h3>
          <ol className="nb-trip-route">
            {route.stops.map((stop) => {
              const passed = selected.tripId !== null && stop.position < selected.nextStopIndex;
              const approaching = !passed && selected.tripActive && stop.position === selected.nextStopIndex
                && statusOf(selected) === 'LIVE' && selected.position
                && haversineMeters(stop, selected.position) <= 500;
              return <li key={stop.position}>{stop.name}{stop.id === boardingStopId && <strong> · Your boarding stop</strong>} <span>{passed ? 'Passed' : approaching ? 'Approaching' : 'Upcoming'}</span></li>;
            })}
          </ol>
          <Link className="nb-btn nb-btn-yellow nb-btn-wide" to={`/student/routes/${route.id}`}>
            View Full Route <span aria-hidden="true">→</span>
          </Link>
        </div>
      )}
    </section>
  );
}

/** Plain-language explanation of the tracking state, so colour is never the only signal. */
function statusSentence(bus: BusLive, status: TrackingStatus): string {
  switch (status) {
    case 'LIVE':
      return 'The latest position meets the current live tracking threshold.';
    case 'DEGRADED':
      return 'Position is older or less precise than usual.';
    case 'STALE':
      return 'No recent position. The marker shows the last known location.';
    case 'OFFLINE':
      return 'Live updates are disconnected. Positions may be out of date.';
    case 'SCHEDULED':
      return bus.completed ? 'The last trip has ended.' : 'No trip is active for this bus.';
    default:
      return 'The driver has not sent a location for this trip yet.';
  }
}

/**
 * A statistic that distinguishes loading and unavailable from a genuine zero:
 * only state "ready" shows a number.
 */
function StatCard({
  tone,
  icon,
  label,
  hint,
  value,
  state,
  to
}: {
  tone: 'yellow' | 'blue' | 'green' | 'pink';
  icon: IconName;
  label: string;
  hint: string;
  value: number | string;
  state: 'loading' | 'unavailable' | 'ready';
  to: string;
}) {
  const shown = state === 'ready' ? String(value) : state === 'loading' ? 'Loading' : 'Unavailable';
  // The link name is the visible text (label, value, hint), so it matches what sighted users read.
  return (
    <Link to={to} className={`nb-stat nb-tone-${tone}`}>
      <Icon name={icon} size={28} />
      <span className="nb-stat-text">
        <span className="nb-stat-label">{label}</span>
        <span className={`nb-stat-value${state === 'ready' ? '' : ' nb-stat-muted'}`}>{shown}</span>
        <span className="nb-stat-hint">{hint}</span>
      </span>
    </Link>
  );
}

function QuickTile({ to, icon, label }: { to: string; icon: IconName; label: string }) {
  return (
    <Link to={to} className="nb-tile">
      <Icon name={icon} size={26} />
      <span>{label}</span>
    </Link>
  );
}
