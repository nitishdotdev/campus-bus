import { StudentLocation, useStudentLocation } from './StudentLocation';
import { arrivalRange, forecastDetail, serviceRank, stopArrival, suggestedService } from './studentArrival';
import { JourneyPickup } from './JourneyPickup';
import { matchesBus } from './busSearch';
import { arrivalLabel } from '../../lib/currentForecast';
import { TransportNotifications } from '../../components/student/TransportNotifications';
import { ServiceNoticeList, useServiceNotices } from '../../components/ServiceNotices';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { formatKolkataTime, haversineMeters, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useLiveBuses } from '../../lib/live';
import { etaLabel, ISO_DAY_SHORT, nextDeparture, useAccessibleFleet, useEverConnected, type BoardingPreference, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon, type IconName } from '../../components/student/Icons';
import { confirmedMapBus, LiveMap, type MapBus } from '../../components/LiveMap';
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
  const { routes, routesError, cachedAt, routeCache, announcements, announcementsError, unreadCount, isRead, markRead, savedRoutes } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const service = useServiceNotices();
  const savedPreference = useApiData<BoardingPreference>('/api/boarding-preference');
  const [savingStop, setSavingStop] = useState(false);
  const preference = savedPreference.data?.preference;
  const [params, setParams] = useSearchParams();
  const [trackedRouteId, setTrackedRouteId] = useState<number | null>(null);
  const location = useLocation();
  const routeList = useMemo(() => routes ?? [], [routes]);

  const routesLoaded = routes !== null;
  // "Track Bus Live" links to #live-panel; scroll there when the hash is set on this page.
  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [location.hash, location.key, routesLoaded]);

  const requestedRoute = Number(params.get('route'));
  const preferredRoute = routeList.find((route) => route.id === preference?.routeId);
  const preferredStop = preferredRoute?.stops.find((stop) => stop.id === preference?.stopId);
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
  const activeRouteIds = new Set(fleet.buses.filter(b => b.tripActive && !b.completed && b.busStatus !== 'disabled').map(b => b.routeId));
  const liveRouteIds = new Set(fleet.buses.filter(b => b.status === 'LIVE' && activeRouteIds.has(b.routeId) && !b.completed && b.busStatus !== 'disabled').map(b => b.routeId));
  const runningRoute = !isDemo ? routeList.find(r => liveRouteIds.has(r.id)) ?? routeList.find(r => activeRouteIds.has(r.id)) : undefined;
  const lastKnownRoute = cachedAt !== null && routeCache
    ? routeList.find(route => Object.values(routeCache.get(route.id) ?? {}).some(bus => bus.tripActive && bus.position))
    : undefined;
  const activeRoute = requestedRoute ? routeList.find((r) => r.id === requestedRoute) ?? null
    : rememberedRoute ?? trackedRoute ?? preferredRoute ?? runningRoute ?? lastKnownRoute ?? servedRoute ?? routeList[0] ?? null;
  const initialBusId = urlBusId ?? (remembered && activeRoute && remembered.routeId === activeRoute.id ? remembered.busId : null);

  const routeId = activeRoute?.id;
  const changeBus = useCallback((id: number | null) => {
    if (routeId !== undefined) setParams({ route: String(routeId), ...(id ? { bus: String(id) } : {}) },
      { replace: true, preventScrollReset: true });
  }, [routeId, setParams]);
  const live = useLiveBuses(activeRoute ? { kind: 'route', routeId: activeRoute.id, hideDisabled: true, routeCache } : null);
  // Use the same versioned snapshot as the map whenever the boarding route is open.
  const showingPreferred = preferredRoute && activeRoute?.id === preferredRoute.id;
  const preferredBuses = showingPreferred ? live.buses : fleet.buses.filter(bus => bus.routeId === preferredRoute?.id);
  const arrivals = preferredBuses.flatMap(bus => {
    const stop = bus.forecast?.stops.find(stop => stop.position === preferredStop?.position);
    return stop ? [{ bus, etaS: stop.etaS }] : [];
  }).sort((a, b) => a.etaS - b.etaS);
  const selectedBus = !isDemo ? live.buses.find(bus => bus.busId === initialBusId) : undefined;
  const selectedRoute = selectedBus ? activeRoute : null;
  const fleetStatuses = new Map(fleet.buses.map(bus => [bus.busId, bus.status]));
  const preferredStatus = (bus: BusLive): TrackingStatus => showingPreferred ? live.statusOf(bus)
    : fleetStatuses.get(bus.busId) ?? 'UNKNOWN';
  const preferredBus = !isDemo && initialBusId && showingPreferred
    ? selectedBus
    : preferredBuses.find(bus => bus.busId === initialBusId)
    ?? (!isDemo && preferredRoute ? suggestedService(preferredBuses, preferredStatus, preferredStop?.position) : null)
    ?? arrivals[0]?.bus
    ?? preferredBuses.find(bus => bus.tripActive && !bus.completed && bus.nextStopIndex <= (preferredStop?.position ?? Infinity))
    ?? preferredBuses.find(bus => bus.tripActive) ?? preferredBuses[0];
  const boardingETA = preferredBus?.forecast?.stops.find(stop => stop.position === preferredStop?.position);
  const scheduleRoute = selectedRoute ?? preferredRoute;
  const serviceMinute = Math.floor(fleet.nowMs / 60_000);
  const upcoming = useMemo(() => {
    const savedRouteList = routeList.filter(route => savedRoutes?.includes(route.id));
    const relevant = scheduleRoute ? [scheduleRoute] : savedRouteList.length ? savedRouteList : routeList;
    return nextDeparture(relevant, serviceMinute * 60_000, (scheduleId, date) => Boolean(
      service.data?.notices.some(notice => notice.scheduleId === scheduleId && notice.serviceDate === date && notice.status === 'cancelled')
    ));
  }, [scheduleRoute, routeList, savedRoutes, serviceMinute, service.data]);
  const delayed = upcoming && service.data?.notices.some(notice =>
    notice.scheduleId === upcoming.schedule.id && notice.serviceDate === upcoming.serviceDate && notice.status === 'delayed');
  const timetableAvailable = cachedAt === null && routes !== null && service.data !== null && !service.error;
  const activeBuses = fleet.buses.filter((b) => b.status === 'LIVE').length;

  const routesState = routes !== null ? 'ready' : routesError ? 'unavailable' : 'loading';
  const fleetState = !fleet.loaded ? 'loading' : fleet.ok ? 'ready' : 'unavailable';
  const boardingState = showingPreferred ? (!live.loaded ? live.error ? 'unavailable' : 'loading' : 'ready') : fleetState;
  const updatesState = announcements !== null ? 'ready' : announcementsError ? 'unavailable' : 'loading';

  const tracking = (
    <>
      {requestedRoute > 0 && routes && !activeRoute && <p role="status">The selected route is no longer available.</p>}

      {activeRoute && (
        <div className="nb-dash-grid">
          <LiveRoutePanel
            key={activeRoute.id}
            live={live} onBusChange={changeBus}
            preferences={savedPreference} savingStop={savingStop} setSavingStop={setSavingStop}
            route={activeRoute} routes={routeList} userId={storedUserId} initialBusId={initialBusId}
            boardingStopId={activeRoute.id === preferredRoute?.id ? preferredStop?.id : undefined}
            onRouteChange={(id) => setParams({ route: String(id) })}
            suggestedRoute={fleet.ok && runningRoute?.id !== activeRoute.id && !activeRouteIds.has(activeRoute.id) ? runningRoute : undefined}
            onTrackRoute={setTrackedRouteId}
          />
        </div>
      )}
    </>
  );

  return (
    <div className={isDemo ? 'nb-dashboard nb-journey nb-demo-journey' : 'nb-dashboard nb-journey'}>
      {isDemo && <h1 className="sr-only">Dashboard</h1>}
      {!isDemo && <header className="nb-journey-head">
        <div>
          <h1 className="nb-page-title">Dashboard</h1>
          <h2 id="welcome-heading">Welcome, {user?.fullName}!</h2>
        </div>
        <JourneySearch fleet={fleet} routes={routeList} />
      </header>}
      {isDemo && <JourneySearch fleet={fleet} routes={routeList} />}
      {!isDemo && <div className="nb-route-actions">
        <Link className="nb-journey-jump nb-saved-buses-link" to={p('/student/buses?saved=buses')}><Icon name="bus" size={18} /> Saved buses →</Link>
        <Link className="nb-journey-jump" to={p('/student/routes')}><Icon name="route" size={18} /> Saved routes →</Link>
      </div>}
      {routesError && <p className="nb-alert nb-alert-error" role="alert">Routes could not load: {routesError}</p>}
      {routes !== null && routeList.length === 0 && <p className="nb-empty">No active routes are open to students yet.</p>}

      <div className={isDemo ? "nb-demo-ticket-wrap" : "nb-live-area"}>
      {!isDemo && tracking}
      <section className="nb-journey-ticket" aria-labelledby="my-bus-heading">
        <div className="nb-journey-route">
          <h2 id="my-bus-heading"><Icon name="route" size={18} /> My Bus</h2>
          {!savedPreference.error && selectedRoute && selectedRoute.id !== preferredRoute?.id ? (
            <>
              <strong>{selectedBus?.busCode}</strong>
              <p>{selectedRoute.name}</p>
              <div className="nb-journey-links">
                <a className="nb-btn" href="#live-panel">View live tracking</a>
                <Link to={p('/student/buses')}>Browse available buses</Link>
              </div>
            </>
          ) : savedPreference.error ? (
            <div role="alert">{savedPreference.error} <button className="nb-btn" type="button" onClick={savedPreference.reload}>Retry</button></div>
          ) : routesState === 'unavailable' ? <span>Your route is unavailable.</span> : preferredRoute ? (
            <>
              <strong>{preferredStop?.name ?? preferredRoute.name}</strong>
              {preferredStop && <p>{preferredRoute.name} · {!isDemo && preferredBus
                ? `${preferredBus.busCode} · ${stopArrival(preferredBus, preferredStatus(preferredBus), preferredStop.position)}`
                : boardingETA
                ? `${preferredBus?.busCode} · ${arrivalLabel(boardingETA.etaS, boardingETA.uncertaintyS, boardingETA.confidence)}`
                : preferredBus?.tripActive && preferredBus.nextStopIndex > preferredStop.position
                  ? `${preferredBus.busCode} passed this stop` : 'No boarding ETA yet'}</p>}
              <div className="nb-journey-links">
                {boardingState === 'loading' ? <span>Checking buses…</span>
                  : boardingState === 'unavailable' ? <span>Bus information unavailable</span>
                  : preferredBus ? (
                    <Link className="nb-btn" to={p(`/student?route=${preferredRoute.id}&bus=${preferredBus.busId}#live-panel`)}>
                      View {preferredBus.busCode}
                    </Link>
                  ) : <span>No bus is assigned to this route.</span>}
                <Link to={p(`/student/routes/${preferredRoute.id}`)}>{preferredStop ? 'Change stop' : 'Set boarding stop'}</Link>
              </div>
            </>
          ) : !savedPreference.data || routesState === 'loading' ? <span>Loading your preference…</span> : (
            <Link className="nb-btn nb-btn-yellow" to={p('/student/buses')}>Browse available buses</Link>
          )}
        </div>
        <Link className="nb-journey-schedule" to={p(upcoming ? `/student/schedules?route=${upcoming.route.id}` : '/student/schedules')}>
          <span><Icon name="calendar" size={18} /> Next Departure · IST</span>
          <strong>{cachedAt !== null ? 'Cached timetable' : routesState !== 'ready' || service.error ? 'Check schedules' : !service.data ? 'Loading…' : delayed ? 'Delayed' : upcoming ? upcoming.schedule.departureTime : 'No departure'}</strong>
          <span>{timetableAvailable && upcoming
            ? `${upcoming.offset === 0 ? 'Today' : ISO_DAY_SHORT[upcoming.weekday - 1]} · ${upcoming.route.name}`
            : 'View service times'}</span>
        </Link>
      </section>
      </div>
      <ServiceNoticeList service={service} routeId={routeId} />
      {isDemo && tracking}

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

      <div className="nb-update-columns">
        <TransportNotifications />
        <div className="nb-student-secondary">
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
    </div>
  );
}

function JourneySearch({ fleet, routes }: { fleet: ReturnType<typeof useAccessibleFleet>; routes: RouteDto[] }) {
  const p = usePath();
  const demo = useIsDemo();
  const { rememberSearch, recentSearches, clearSearches } = useStudent();
  const [query, setQuery] = useState('');
  const results = useMemo(() => {
    if (!query.trim()) return [];
    const byId = new Map(routes.map(route => [route.id, route]));
    return fleet.buses.filter(bus => bus.busStatus !== 'disabled' && bus.routeId !== null &&
      byId.has(bus.routeId) && matchesBus(bus, byId.get(bus.routeId), query, demo));
  }, [fleet.buses, routes, query, demo]);

  return (
    <div role="search" aria-label="Find a bus" className="nb-find-bus">
      <label className="nb-field">
        <span className="sr-only">Search by bus, route or stop</span>
        <input type="search" placeholder="Bus number, route or stop" maxLength={80} autoComplete="off"
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {!query && recentSearches.length > 0 && <div className="nb-recent-searches">
        <strong>Recent</strong>
        {recentSearches.map(item => <button className="nb-link-btn" type="button" key={item} onClick={() => setQuery(item)}>{item}</button>)}
        <button type="button" className="nb-link-btn" onClick={clearSearches}>Clear searches</button>
      </div>}
      {query.trim() && <>
        <span role="status">{!fleet.loaded ? 'Checking buses…' : !fleet.ok ? 'Bus information unavailable'
          : !results.length ? 'No matching buses' : results.length > 5 ? `Showing 5 of ${results.length}. Refine your search.` : `${results.length} matching`}</span>
        {results.slice(0, 5).map(bus =>
          <Link key={bus.busId} to={p(`/student?route=${bus.routeId}&bus=${bus.busId}#live-panel`)}
            onClick={() => { rememberSearch(query); setQuery(''); }}>
            <strong>{bus.busCode}</strong> {bus.routeName} <StatusBadge status={bus.status} />
          </Link>
        )}
      </>}
    </div>
  );
}

function LiveRoutePanel({
  live, onBusChange, preferences, savingStop, setSavingStop,
  route,
  routes,
  userId,
  initialBusId,
  boardingStopId,
  onRouteChange,
  suggestedRoute,
  onTrackRoute
}: {
  live: ReturnType<typeof useLiveBuses>;
  preferences: ReturnType<typeof useApiData<BoardingPreference>>;
  savingStop: boolean;
  setSavingStop: (saving: boolean) => void;
  onBusChange: (id: number | null) => void;
  route: RouteDto;
  routes: RouteDto[];
  userId: number | undefined;
  initialBusId: number | null;
  boardingStopId?: number;
  onRouteChange: (id: number) => void;
  suggestedRoute?: RouteDto;
  onTrackRoute: (routeId: number) => void;
}) {
  const everConnected = useEverConnected(live.connected);
  const isDemo = useIsDemo();
  // Only demo visitors start on a reporting bus. Explicitly clearing a pick must stay cleared.
  const [example, setExample] = useState<number | null | undefined>();
  const choice = initialBusId ?? (isDemo ? example : null);
  const [unavailable, setUnavailable] = useState(false);
  const [cleared, setCleared] = useState(false);
  const { buses: fleetBuses, statusOf } = live;
  const buses = useMemo(() => isDemo ? fleetBuses : [...fleetBuses].sort((a, b) =>
    serviceRank(a, statusOf(a)) - serviceRank(b, statusOf(b))), [fleetBuses, statusOf, isDemo]);
  const boarding = route.stops.find(stop => stop.id === boardingStopId);
  const chosenId = choice === undefined
    ? buses.find(bus => bus.tripActive && live.statusOf(bus) === 'LIVE')?.busId
      ?? buses.find(bus => bus.tripActive)?.busId ?? buses[0]?.busId ?? null
    : choice;
  const chosen = chosenId === null ? null : buses.find(b => b.busId === chosenId) ?? null;
  const suggestedBus = !isDemo && !cleared && !unavailable && chosenId === null
    ? suggestedService(buses, live.statusOf, boarding?.position)
    : null;
  const selected = chosen ?? suggestedBus;
  const location = useStudentLocation(!isDemo, selected, selected ? live.statusOf(selected) : null);

  // Persist only intentional selections; an automatic live hint must not pin an idle route.
  const selectedAvailable = chosen !== null;

  // Once the college's buses for this route have loaded, a chosen bus must still be one of them. A bus that is
  // deleted, disabled or reassigned is cleared and the student is asked to choose again. Nothing replaces it.
  useEffect(() => {
    if (!live.loaded || chosenId === null || (!isDemo && live.error && !selectedAvailable)) return;
    // Keep the student's route open even if its last bus is removed from the fleet.
    onTrackRoute(route.id);
    if (selectedAvailable) {
      if (choice === undefined) setExample(chosenId);
      if (userId !== undefined) saveTrackedBus(userId, { busId: chosenId, routeId: route.id });
      return;
    }
    if (isDemo) setExample(null);
    onBusChange(null);
    setUnavailable(true);
    setCleared(true);
    if (userId !== undefined) clearTrackedBus(userId);
  }, [live.loaded, live.error, selectedAvailable, chosenId, route.id, userId, onTrackRoute, onBusChange, isDemo, choice]);

  const pick = (id: number) => {
    onTrackRoute(route.id);
    setUnavailable(false);
    setCleared(false);
    onBusChange(id);
  };
  const clearChoice = () => {
    if (isDemo) setExample(null);
    else setCleared(true);
    onBusChange(null);
    setUnavailable(false);
    if (userId !== undefined) clearTrackedBus(userId);
  };

  const mapBuses: MapBus[] = useMemo(
    () =>
      isDemo ? buses
        .filter((b) => b.position)
        .map((b) => ({ id: b.busId, label: b.busCode, lat: b.position!.lat, lng: b.position!.lng, status: live.statusOf(b) }))
        : buses.flatMap(bus => {
          const marker = confirmedMapBus(bus, live.statusOf(bus));
          return marker ? [marker] : [];
        }),
    // statusOf depends on connection and clock; include them so markers refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buses, live.connected, live.nowMs, isDemo]
  );

  return (
    <>
      <section id="live-panel" className="nb-panel nb-map-panel" aria-labelledby="live-heading">
        <header className="nb-panel-head nb-yellow">
          <Icon name="pin" />
          <h2 id="live-heading">Live Bus Tracking</h2>
          <span className={`nb-conn ${live.connected ? 'on' : 'off'}`} role="status">
            {live.connected ? isDemo ? 'Simulated' : 'Connected' : !isDemo && !live.network ? 'Offline · Reconnecting when online' : 'Reconnecting…'}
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
          {buses.length > 0 && <label className="nb-select-label">
            <span>Bus</span>
            <select value={selected?.busId ?? ''} onChange={event => event.target.value ? pick(Number(event.target.value)) : clearChoice()}>
              <option value="">Choose bus</option>
              {buses.map(b => <option key={b.busId} value={b.busId}>{isDemo && demoBusName(b.busId, b.busCode) ? `${demoBusName(b.busId, b.busCode)} · ${b.busCode}` : b.busCode}</option>)}
            </select>
          </label>}
          {!isDemo && suggestedRoute && <button type="button" className="nb-btn" onClick={() => onRouteChange(suggestedRoute.id)}>
            Track active route: {suggestedRoute.name}
          </button>}
          {suggestedBus && <button type="button" className="nb-btn" onClick={() => pick(suggestedBus.busId)}>
            Track {suggestedBus.busCode}
          </button>}
          {selected && <a className="nb-journey-jump" href="#tracked-heading">
            Details for {selected.busCode} ↓
          </a>}
        </div>
        {!isDemo && selected && (
          <JourneyPickup key={selected.busId} route={route} bus={selected} status={live.statusOf(selected)}
            preferences={preferences} saving={savingStop} setSaving={setSavingStop} />
        )}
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
        {(everConnected || live.loaded && live.buses.length > 0) && !live.connected && <p className="nb-alert nb-alert-warn" role="status">Live updates paused. Positions shown are the last known.</p>}
        {live.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
        <LiveMap
          stops={route.stops}
          boardingPosition={boarding?.position}
          viewerPosition={location.nearby ? null : location.fix}
          nearbyBusId={location.nearby ? selected?.busId : null}
          proximityRadiusM={location.enabled ? location.radius : undefined}
          nextPosition={selected?.tripActive ? selected.nextStopIndex : undefined}
          buses={mapBuses}
          label={`Live map for ${route.name}`}
          selectedId={chosen?.busId ?? null}
          trackingTargetId={selected?.busId ?? null}
          onSelect={pick}
          recenterControl
          trackingControls
          operationalTracking={!isDemo}
        />
        {!isDemo && <StudentLocation location={location} stop={boarding} bus={selected} />}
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
  const currentStop = !isDemo && selected && statusOf(selected) === 'LIVE' && selected.tripActive
    ? route.stops.find(stop => stop.position === selected.atStopPosition) : undefined;
  const forecast = selected?.forecast?.stops.find(stop => stop.position === boarding?.position);
  const timeline = selected && (
    <>
      <div className="nb-stop-progress">
        <h3>Route stop timeline</h3>
        {selected.tripActive && route.stops.length > 0 && <>
          <span>{Math.min(selected.nextStopIndex, route.stops.length)} / {route.stops.length} {isDemo ? 'passed' : 'reached'}</span>
          <progress aria-label={isDemo ? 'Stops passed' : 'Stops reached'} max={route.stops.length} value={selected.nextStopIndex} />
        </>}
      </div>
      {!isDemo && selected.forecast && <p className="nb-muted">Estimated at {formatKolkataTime(selected.forecast.generatedAt)} IST · Distances follow straight lines between stops.</p>}
      <ol className="nb-trip-route">
        {route.stops.map((stop) => {
          const here = currentStop?.position === stop.position;
          const lastReached = !isDemo && selected.tripActive && !selected.completed && statusOf(selected) !== 'LIVE'
            && stop.position === selected.nextStopIndex - 1;
          const passed = !here && !lastReached && selected.tripActive && selected.tripId !== null && stop.position < selected.nextStopIndex;
          const approaching = !passed && selected.tripActive && stop.position === selected.nextStopIndex
            && statusOf(selected) === 'LIVE' && selected.position
            && (isDemo ? haversineMeters(stop, selected.position) <= 500 : (selected.forecast?.stops[0]?.remainingM ?? Infinity) <= 500);
          const prediction = statusOf(selected) === 'LIVE' ? selected.forecast?.stops.find((s) => s.position === stop.position) : undefined;
          return <li key={stop.position} aria-current={currentStop ? here ? 'step' : undefined : selected.tripActive && stop.position === selected.nextStopIndex ? 'step' : undefined}
            className={passed ? 'nb-passed' : undefined}>
            <div>{stop.name}{stop.id === boardingStopId && <strong className="nb-boarding-label">Your boarding stop</strong>}</div>
            <span>{here ? 'At stop' : lastReached ? 'Last reached' : passed ? 'Passed' : approaching ? 'Approaching' : !selected.tripActive ? 'Scheduled' : stop.position === selected.nextStopIndex ? 'Next' : 'Upcoming'}</span>
            {!isDemo && !passed && !lastReached && !here && selected.tripActive && !prediction && <small>{stopArrival(selected, statusOf(selected), stop.position)}</small>}
            {!passed && !here && (!isDemo || stop.position !== selected.nextStopIndex) && prediction?.position === stop.position && <small>
              <time dateTime={prediction.arrivalAt}>{formatKolkataTime(prediction.arrivalAt)}</time> · {isDemo ? <>{arrivalLabel(prediction.etaS)} ±{Math.ceil(prediction.uncertaintyS / 60)} min</> : <>{arrivalRange(prediction)} · {forecastDetail(selected, prediction)}</>} · {prediction.remainingM < 1000 ? `${Math.round(prediction.remainingM)} m` : `${(prediction.remainingM / 1000).toFixed(1)} km`}
            </small>}</li>;
        })}
      </ol>
      <Link className="nb-btn nb-btn-yellow nb-btn-wide" to={p(`/student/routes/${route.id}`)}>
        View Full Route <span aria-hidden="true">→</span>
      </Link>
    </>
  );
  return (
    <>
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
            <button type="button" className="nb-link-btn" onClick={onClear}>Choose another bus</button>
          </div>
          {!selected.position && (
            <p className="nb-alert nb-alert-warn" role="status">
              Live location is unavailable for this bus. The map shows its route. No position or ETA is estimated.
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
              <span>{!isDemo ? stopArrival(selected, statusOf(selected), boarding.position) : !selected.tripActive ? 'No active trip · Check the timetable'
                : boarding.position < selected.nextStopIndex ? 'Already passed · Check the next departure'
                : forecast ? arrivalLabel(forecast.etaS, forecast.uncertaintyS, forecast.confidence)
                : 'No reliable ETA yet · Check service notices'}</span>
            </div>
          )}
          {selected.position && statusOf(selected) !== 'LIVE' && <p className="nb-muted nb-status-sentence">{statusSentence(selected, statusOf(selected))}</p>}
          <p className="nb-muted">
            {selected.driverName && <>Driver · {selected.driverName} </>}
            {statusOf(selected) === 'LIVE' && selected.position?.speedMps != null &&
              <> · {selected.position.speedMps < 0.5 ? 'Stationary' : `${Math.round(selected.position.speedMps * 3.6)} km/h`}</>}
            {selected.position && <> · GPS ±{Math.ceil(selected.position.accuracyM)} m</>}
          </p>
          <dl className="nb-facts">
            {!isDemo && <>
              {currentStop && <div><dt>At stop</dt><dd>{currentStop.name}</dd></div>}
              <div>
                <dt><Icon name="pin" size={18} /> Next stop</dt>
                <dd>{nextStopLabel(selected)}</dd>
              </div>
              <div>
                <dt><Icon name="clock" size={18} /> ETA</dt>
                <dd>{stopArrival(selected, statusOf(selected))}</dd>
              </div>
            </>}
            <div>
              <dt><Icon name="check" size={18} /> Last update</dt>
              <dd>
                {selected.position
                  ? `${formatKolkataTime(selected.position.recordedAt)} (${Math.max(0, Math.round((nowMs - Math.min(Date.parse(selected.position.recordedAt), Date.parse(selected.position.receivedAt))) / 1000))}s ago)`
                  : 'No location reported yet'}
              </dd>
            </div>
          </dl>
          {selected.tripActive && selected.tripId && statusOf(selected) === 'LIVE' && (
            <Link className="nb-btn" to={p(`/student/chat?trip=${selected.tripId}`)}>Open Bus Chat</Link>
          )}
          {isDemo && timeline}
        </div>
      )}
    </section>
    {!isDemo && timeline && <section className="nb-card nb-progress-card" aria-label="Route progress">{timeline}</section>}
    </>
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
          <p className="nb-muted">{route.name} · {route.stops.length} stops</p>
          <ul className="nb-bus-choices">
            {buses.map((b) => (
              <li key={b.busId}>
                <button type="button" className="nb-btn" onClick={() => onPick(b.busId)}>
                  Track {b.busCode}{isDemo && demoBusName(b.busId, b.busCode) && ` · ${demoBusName(b.busId, b.busCode)}`}
                </button>
                <StatusBadge status={statusOf(b)} />
                {b.tripActive && !b.completed && b.nextStopName && <small>Next · {b.nextStopName} {!isDemo ? stopArrival(b, statusOf(b)) : b.forecast && `· ${arrivalLabel(b.etaToNextStopS)} · Low confidence`}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
      <Link className="nb-btn nb-btn-yellow" to={p('/student/buses')}>Browse available buses</Link>
      <Link className="nb-journey-jump" to={p(`/student/routes/${route.id}`)}>Choose boarding stop →</Link>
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
        <span className="sr-only">{hint}</span>
      </span>
    </Link>
  );
}
