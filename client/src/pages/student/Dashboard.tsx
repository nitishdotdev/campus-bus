import { arrivalLabel } from '../../lib/currentForecast';
import { TransportNotifications } from '../../components/student/TransportNotifications';
import { ServiceNoticeList, useServiceNotices } from '../../components/ServiceNotices';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { formatKolkataTime, haversineMeters, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useLiveBuses } from '../../lib/live';
import { etaLabel, ISO_DAY_SHORT, nextDeparture, useAccessibleFleet, useEverConnected, type BoardingPreference, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon, type IconName } from '../../components/student/Icons';
import { LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';
import { clearTrackedBus, readTrackedBus, saveTrackedBus } from '../../lib/trackedBus';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { demoBusName } from '../../demo/fixtures';
import './demoJourney.css';

export function StudentDashboard() {
  const p = usePath();
  const { user } = useAuth();
  // The demo never reads or writes the browser's saved bus choice, so visitors leave no trace in storage.
  const isDemo = useIsDemo();
  const storedUserId = isDemo ? undefined : user?.id;
  const { routes, routesError, announcements, announcementsError, unreadCount, isRead, markRead, savedRoutes } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const service = useServiceNotices();
  const savedPreference = useApiData<BoardingPreference>('/api/boarding-preference');
  const preference = savedPreference.data?.preference;
  const [params, setParams] = useSearchParams();
  const [trackedRouteId, setTrackedRouteId] = useState<number | null>(null);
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
  // A bus named in the link wins. Otherwise the bus remembered for this student is used, if it belongs to the route shown.
  // Real students always choose their own bus. The demo can show an example journey immediately.
  const urlBusId = Number(params.get('bus')) || null;
  const remembered = user && !isDemo && urlBusId === null && !requestedRoute ? readTrackedBus(user.id) : null;
  const rememberedRoute = remembered ? routeList.find((r) => r.id === remembered.routeId) ?? null : null;
  const trackedRoute = routeList.find((r) => r.id === trackedRouteId);
  // A newly created route has no bus until the college assigns one. Do not make an
  // unserved, lower-sorting route the default in place of an available service.
  const servedRoutes = new Set(fleet.buses.filter((b) => b.busStatus !== 'disabled').map((b) => b.routeId));
  const servedRoute = routeList.find((r) => servedRoutes.has(r.id));
  const activeRoute = requestedRoute ? routeList.find((r) => r.id === requestedRoute) ?? null
    : rememberedRoute ?? trackedRoute ?? preferredRoute ?? servedRoute ?? routeList[0] ?? null;
  const initialBusId = urlBusId ?? (remembered && activeRoute && remembered.routeId === activeRoute.id ? remembered.busId : null);

  const savedRouteList = routeList.filter((route) => savedRoutes?.includes(route.id));
  const relevant = preferredRoute ? [preferredRoute] : savedRouteList.length ? savedRouteList : routeList;
  const upcoming = nextDeparture(relevant, Date.now(), (scheduleId, date) => Boolean(
    service.data?.notices.some((notice) => notice.scheduleId === scheduleId && notice.serviceDate === date && notice.status === 'cancelled')
  ));
  const delayed = upcoming && service.data?.notices.some(notice =>
    notice.scheduleId === upcoming.schedule.id && notice.serviceDate === upcoming.serviceDate && notice.status === 'delayed');
  const timetableAvailable = routes !== null && service.data !== null && !service.error;
  const activeBuses = fleet.buses.filter((b) => b.status === 'LIVE').length;

  const routesState = routes !== null ? 'ready' : routesError ? 'unavailable' : 'loading';
  const fleetState = !fleet.loaded ? 'loading' : fleet.ok ? 'ready' : 'unavailable';
  const updatesState = announcements !== null ? 'ready' : announcementsError ? 'unavailable' : 'loading';

  const tracking = (
    <>
      {requestedRoute > 0 && routes && !activeRoute && <p role="status">The selected route is no longer available.</p>}

      {activeRoute && (
        <div className="nb-dash-grid">
          <LiveRoutePanel
            key={`${activeRoute.id}:${urlBusId ?? 'none'}`}
            route={activeRoute} routes={routeList} userId={storedUserId} initialBusId={initialBusId}
            boardingStopId={activeRoute.id === preferredRoute?.id ? preferredStop?.id : undefined}
            onRouteChange={(id) => setParams({ route: String(id) })}
            onTrackRoute={setTrackedRouteId}
          />
        </div>
      )}
    </>
  );

  return (
    <div className={isDemo ? 'nb-dashboard nb-journey nb-demo-journey' : 'nb-dashboard nb-journey'}>
      <h1 className="sr-only">Dashboard</h1>
      {isDemo && tracking}
      <ServiceNoticeList service={service} />

      {!isDemo && <header className="nb-journey-head">
        <h2 id="welcome-heading">Welcome, {user?.fullName}!</h2>
      </header>}

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>}
      {routes !== null && routeList.length === 0 && <p className="nb-empty">No active routes are open to students yet.</p>}

      <section className="nb-journey-ticket" aria-labelledby="my-bus-heading">
        <div className="nb-journey-route">
          <h2 id="my-bus-heading"><Icon name="route" size={18} /> My Bus</h2>
          {savedPreference.error ? (
            <div role="alert">{savedPreference.error} <button className="nb-btn" type="button" onClick={savedPreference.reload}>Retry</button></div>
          ) : routesState === 'unavailable' ? <span>Your route is unavailable.</span> : preferredRoute ? (
            <>
              <strong>{preferredRoute.name}</strong>
              {preferredStop && <p>Boarding at {preferredStop.name}</p>}
              <div className="nb-journey-links">
                {fleetState === 'loading' ? <span>Checking buses…</span>
                  : fleetState === 'unavailable' ? <span>Bus information unavailable</span>
                  : preferredBus ? (
                    <Link className="nb-btn" to={p(`/student?route=${preferredRoute.id}&bus=${preferredBus.busId}#live-panel`)}>
                      View {preferredBus.busCode}
                    </Link>
                  ) : <span>No bus is assigned to this route.</span>}
                <Link to={p(`/student/routes/${preferredRoute.id}`)}>{preferredStop ? 'Change stop' : 'Set boarding stop'}</Link>
              </div>
            </>
          ) : !savedPreference.data || routesState === 'loading' ? <span>Loading your preference…</span> : (
            <>
              <strong>Where do you board?</strong>
              <Link className="nb-btn nb-btn-yellow" to={p('/student/buses')}>Browse available buses</Link>
            </>
          )}
        </div>
        <Link className="nb-journey-schedule" to={p('/student/schedules')}>
          <span><Icon name="calendar" size={18} /> Next Departure · IST</span>
          <strong>{routesState !== 'ready' || service.error ? 'Check schedules' : !service.data ? 'Loading…' : delayed ? 'Delayed' : upcoming ? upcoming.schedule.departureTime : 'No departure'}</strong>
          <span>{timetableAvailable && upcoming
            ? `${upcoming.offset === 0 ? 'Today' : ISO_DAY_SHORT[upcoming.weekday - 1]} · ${upcoming.route.name}`
            : 'View service times'}</span>
        </Link>
      </section>
      {!isDemo && tracking}

      {!isDemo && <section className="nb-stats" aria-label="Service summary">
        <StatCard
          tone="yellow"
          icon="bus"
          label="Live Buses"
          hint="Buses reporting fresh GPS"
          to={p('/student/buses?trip=live')}
          state={fleetState}
          value={activeBuses}
        />
        <StatCard
          tone="blue"
          icon="route"
          label="Available Buses"
          hint="Buses available to your college"
          to={p('/student/buses')}
          state={fleetState}
          value={fleet.buses.filter((bus) => bus.routeId !== null && bus.busStatus !== 'disabled').length}
        />
        <StatCard
          tone="pink"
          icon="bell"
          label="Unread Updates"
          hint="Announcements you have not read"
          to={p('/student/announcements')}
          state={updatesState}
          value={unreadCount}
        />
      </section>}

      <TransportNotifications />
      <div className="nb-dash-grid nb-dash-grid-2 nb-student-secondary">
        {!isDemo && <section className="nb-panel" aria-labelledby="actions-heading">
          <header className="nb-panel-head nb-sky">
            <Icon name="zap" />
            <h2 id="actions-heading">Quick Actions</h2>
          </header>
          <div className="nb-tiles">
            <QuickTile to={p('/student/schedules')} icon="calendar" label="View Schedules" />
            <QuickTile to={p('/student/routes')} icon="pin" label="Saved Routes" />
            <QuickTile to={p('/student/chat')} icon="bell" label="Bus Chat" />
            <QuickTile to={p('/student/buses')} icon="bus" label="Available Buses" />
          </div>
        </section>}

        <section className="nb-panel" aria-labelledby="announcements-heading">
          <header className="nb-panel-head nb-pink">
            <Icon name="megaphone" />
            <h2 id="announcements-heading">Latest Announcements</h2>
            <Link to={p('/student/announcements')} className="nb-viewall">View All <span aria-hidden="true">→</span></Link>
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
  userId,
  initialBusId,
  boardingStopId,
  onRouteChange,
  onTrackRoute
}: {
  route: RouteDto;
  routes: RouteDto[];
  userId: number | undefined;
  initialBusId: number | null;
  boardingStopId?: number;
  onRouteChange: (id: number) => void;
  onTrackRoute: (routeId: number) => void;
}) {
  const live = useLiveBuses({ kind: 'route', routeId: route.id, hideDisabled: true });
  const everConnected = useEverConnected(live.connected);
  const isDemo = useIsDemo();
  // Only demo visitors start on a reporting bus. Explicitly clearing a pick must stay cleared.
  const [choice, setChosenId] = useState<number | null | undefined>(isDemo && initialBusId === null ? undefined : initialBusId);
  const [unavailable, setUnavailable] = useState(false);
  const buses = live.buses;
  const chosenId = choice === undefined
    ? buses.find(bus => bus.tripActive && live.statusOf(bus) === 'LIVE')?.busId
      ?? buses.find(bus => bus.tripActive)?.busId ?? buses[0]?.busId ?? null
    : choice;
  const selected: BusLive | null = chosenId === null ? null : buses.find((b) => b.busId === chosenId) ?? null;

  // The clock and socket refresh bus objects frequently. Store a choice only when its identity or availability changes.
  const selectedAvailable = selected !== null;

  // Once the college's buses for this route have loaded, a chosen bus must still be one of them. A bus that is
  // deleted, disabled or reassigned is cleared and the student is asked to choose again. Nothing replaces it.
  useEffect(() => {
    if (!live.loaded || chosenId === null) return;
    // Keep the student's route open even if its last bus is removed from the fleet.
    onTrackRoute(route.id);
    if (selectedAvailable) {
      if (choice === undefined) setChosenId(chosenId);
      if (userId !== undefined) saveTrackedBus(userId, { busId: chosenId, routeId: route.id });
      return;
    }
    setChosenId(null);
    setUnavailable(true);
    if (userId !== undefined) clearTrackedBus(userId);
  }, [live.loaded, selectedAvailable, chosenId, choice, route.id, userId, onTrackRoute]);

  const pick = (id: number) => {
    onTrackRoute(route.id);
    setUnavailable(false);
    setChosenId(id);
  };
  const clearChoice = () => {
    setChosenId(null);
    setUnavailable(false);
    if (userId !== undefined) clearTrackedBus(userId);
  };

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
            {live.connected ? isDemo ? 'Simulated' : 'Connected' : 'Reconnecting…'}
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
          <a className="nb-journey-jump" href="#tracked-heading">
            {selected ? `Details for ${selected.busCode}` : 'Choose bus'} ↓
          </a>
        </div>
        {isDemo && selected && (
          <div className="nb-demo-arrival">
            <div>
              <span>{demoBusName(selected.busId, selected.busCode) ?? selected.busCode} · Next stop</span>
              <strong>{nextStopLabel(selected)}</strong>
            </div>
            <div>
              <span>Estimated arrival</span>
              <strong>{selected.completed ? 'Trip complete' : etaLabel(selected, live.statusOf(selected))}</strong>
            </div>
          </div>
        )}
        {everConnected && !live.connected && <p className="nb-alert nb-alert-warn" role="status">Live updates paused. Positions shown are the last known.</p>}
        {live.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
        <LiveMap
          stops={route.stops}
          buses={mapBuses}
          label={`Live map for ${route.name}`}
          selectedId={selected?.busId ?? null}
          onSelect={pick}
          recenterControl
          trackingControls
        />
      </section>

      <TrackedBusPanel
        route={route}
        boardingStopId={boardingStopId}
        buses={buses}
        selected={selected}
        loaded={live.loaded}
        unavailable={unavailable}
        statusOf={live.statusOf}
        nowMs={live.nowMs}
        onPick={pick}
        onClear={clearChoice}
      />
    </>
  );
}

function nextStopLabel(bus: BusLive) {
  return bus.completed ? 'Route complete' : bus.tripActive ? bus.nextStopName ?? 'Unknown' : 'Not started';
}

function TrackedBusPanel({
  route,
  boardingStopId,
  buses,
  selected,
  loaded,
  unavailable,
  statusOf,
  nowMs,
  onPick,
  onClear
}: {
  route: RouteDto;
  boardingStopId?: number;
  buses: BusLive[];
  selected: BusLive | null;
  loaded: boolean;
  unavailable: boolean;
  statusOf: (b: BusLive) => TrackingStatus;
  nowMs: number;
  onPick: (id: number) => void;
  onClear: () => void;
}) {
  const p = usePath();
  const isDemo = useIsDemo();
  const boarding = route.stops.find(stop => stop.id === boardingStopId);
  const busName = isDemo && selected ? demoBusName(selected.busId, selected.busCode) : undefined;
  const forecast = selected?.forecast?.stops.find(stop => stop.position === boarding?.position);
  return (
    <section className="nb-panel nb-tracked" aria-labelledby="tracked-heading">
      <header className="nb-panel-head nb-yellow">
        <Icon name="bus" />
        <h2 id="tracked-heading" tabIndex={-1}>Tracked Bus</h2>
      </header>
      {!loaded && <p className="nb-loading-line" role="status">Loading buses…</p>}
      {loaded && !selected && <SelectBusPrompt route={route} buses={buses} unavailable={unavailable} statusOf={statusOf} onPick={onPick} />}
      {selected && (
        <div className="nb-tracked-body">
          <div className="nb-tracked-switch">
            {buses.length > 1 && (
              <label className="nb-select-label">
                <span>Bus</span>
                <select value={selected.busId} onChange={(e) => onPick(Number(e.target.value))}>
                  {buses.map((b) => (
                    <option key={b.busId} value={b.busId}>{isDemo && demoBusName(b.busId, b.busCode) ? `${demoBusName(b.busId, b.busCode)} · ${b.busCode}` : b.busCode}</option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className="nb-link-btn" onClick={onClear}>Choose another bus</button>
          </div>
          {!selected.position && (
            <p className="nb-alert nb-alert-warn" role="status">
              Live location is unavailable for this bus. Its route is shown below. No position or ETA is estimated.
            </p>
          )}
          <div className="nb-tracked-head">
            <p className="nb-bus-code">{busName ?? selected.busCode}{busName && <small>Bus {selected.busCode}</small>}</p>
            <StatusBadge status={statusOf(selected)} />
          </div>
          {isDemo && route.stops.length > 0 && <p className="nb-demo-destination">To {route.stops.at(-1)?.name}</p>}
          {boarding && (!isDemo || boarding.position !== selected.nextStopIndex || !selected.tripActive) && (
            <div className="nb-boarding-summary">
              <strong>Boarding at {boarding.name}</strong>
              <span>{!selected.tripActive ? 'No active trip · Check the timetable'
                : boarding.position < selected.nextStopIndex ? 'Already passed · Check the next departure'
                : forecast ? arrivalLabel(forecast.etaS, forecast.uncertaintyS)
                : 'No reliable ETA yet · Check service notices'}</span>
            </div>
          )}
          {(!isDemo || statusOf(selected) !== 'LIVE') && <p className="nb-muted nb-status-sentence">{statusSentence(selected, statusOf(selected))}</p>}
          <p className="nb-muted">
            {selected.driverName && <>Driver · {selected.driverName} </>}
            {statusOf(selected) === 'LIVE' && selected.position?.speedMps != null &&
              <> · {Math.round(selected.position.speedMps * 3.6)} km/h</>}
          </p>
          <dl className="nb-facts">
            {!isDemo && <>
              <div>
                <dt><Icon name="pin" size={18} /> Next stop</dt>
                <dd>{nextStopLabel(selected)}</dd>
              </div>
              <div>
                <dt><Icon name="clock" size={18} /> ETA</dt>
                <dd>{etaLabel(selected, statusOf(selected))}</dd>
              </div>
            </>}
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
            <Link className="nb-btn" to={p(`/student/chat?trip=${selected.tripId}`)}>Open Bus Chat</Link>
          )}
          <h3>Route stop timeline</h3>
          {!isDemo && selected.forecast && <p className="nb-muted">Approximate times follow stops in order. Road conditions may change them.</p>}
          <ol className="nb-trip-route">
            {route.stops.map((stop) => {
              const passed = selected.tripId !== null && stop.position < selected.nextStopIndex;
              const approaching = !passed && selected.tripActive && stop.position === selected.nextStopIndex
                && statusOf(selected) === 'LIVE' && selected.position
                && haversineMeters(stop, selected.position) <= 500;
              const prediction = selected.forecast?.stops[stop.position - selected.nextStopIndex];
              return <li key={stop.position} aria-current={selected.tripActive && stop.position === selected.nextStopIndex ? 'step' : undefined}
                className={passed ? 'nb-passed' : undefined}>{stop.name}{stop.id === boardingStopId && <strong> · Your boarding stop</strong>} <span>{passed ? 'Passed' : approaching ? 'Approaching' : isDemo && !selected.tripActive ? 'Scheduled' : 'Upcoming'}
                {!passed && (!isDemo || stop.position !== selected.nextStopIndex) && prediction?.position === stop.position && <strong> · {arrivalLabel(prediction.etaS)}</strong>}
              </span></li>;
            })}
          </ol>
          <Link className="nb-btn nb-btn-yellow nb-btn-wide" to={p(`/student/routes/${route.id}`)}>
            View Full Route <span aria-hidden="true">→</span>
          </Link>
        </div>
      )}
    </section>
  );
}

/** Plain-language explanation of the tracking state, so colour is never the only signal. */
/** Shown until a student chooses a bus. Lists the buses on this route; "Browse available buses" lists the whole college. */
function SelectBusPrompt({
  route,
  buses,
  unavailable,
  statusOf,
  onPick
}: {
  route: RouteDto;
  buses: BusLive[];
  unavailable: boolean;
  statusOf: (b: BusLive) => TrackingStatus;
  onPick: (id: number) => void;
}) {
  const p = usePath();
  const isDemo = useIsDemo();
  return (
    <div className="nb-select-bus" aria-labelledby="select-bus-title">
      <h3 id="select-bus-title">Select a bus to start tracking</h3>
      {unavailable && <p className="nb-alert nb-alert-warn" role="status">The bus you were tracking is no longer on this route (it was unassigned, disabled or moved). Choose another bus.</p>}
      {buses.length === 0 ? (
        <p className="nb-empty">No buses are available on {route.name} right now.</p>
      ) : (
        <>
          <p className="nb-muted">Choose a bus on {route.name} to see its location, next stop and ETA.</p>
          <ul className="nb-bus-choices">
            {buses.map((b) => (
              <li key={b.busId}>
                <button type="button" className="nb-btn" onClick={() => onPick(b.busId)}>
                  Track {b.busCode}{isDemo && demoBusName(b.busId, b.busCode) && ` · ${demoBusName(b.busId, b.busCode)}`}
                </button>
                <StatusBadge status={statusOf(b)} />
              </li>
            ))}
          </ul>
        </>
      )}
      <Link className="nb-btn nb-btn-yellow" to={p('/student/buses')}>Browse available buses</Link>
    </div>
  );
}

function statusSentence(bus: BusLive, status: TrackingStatus): string {
  switch (status) {
    case 'LIVE':
      return 'Live position received.';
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
