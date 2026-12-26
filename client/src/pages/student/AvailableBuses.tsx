import { matchesBus } from './busSearch';
import { useSavedBuses } from './useSavedBuses';
import { useAuth } from '../../lib/auth';
import { atStop, stopArrival } from './studentArrival';
import { arrivalLabel } from '../../lib/currentForecast';
import { useServiceNotices } from '../../components/ServiceNotices';
import { useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { etaLabel, nextDeparture, useAccessibleFleet } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon } from '../../components/student/Icons';
import { StatusBadge } from '../../components/StatusBadge';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { demoBusName } from '../../demo/fixtures';

const TRIP_FILTERS = ['all', 'live', 'active', 'scheduled', 'inactive'] as const;
type TripFilter = (typeof TRIP_FILTERS)[number];
function parseTripFilter(raw: string | null): TripFilter {
  return TRIP_FILTERS.includes(raw as TripFilter) ? (raw as TripFilter) : 'all';
}
type FleetBus = ReturnType<typeof useAccessibleFleet>['buses'][number];
type StopLike = { name: string; position: number };

export function AvailableBusesPage() {
  const isDemo = useIsDemo();
  const filterId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { routes, routesError, recentSearches, rememberSearch, clearSearches, savedRoutes, savedRoutesError, savingRoute, toggleSavedRoute } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const service = useServiceNotices();
  const [query, setQuery] = useState('');
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const savedBuses = useSavedBuses(isDemo ? undefined : user?.id);
  const savedBusesOnly = !isDemo && params.get('saved') === 'buses';
  const trip = parseTripFilter(params.get('trip'));
  const [sort, setSort] = useState('bus');
  const [savedOnly, setSavedOnly] = useState(false);
  const [boarding, setBoarding] = useState('');
  const [destination, setDestination] = useState('');
  const stops = useMemo(() => [...new Set(routes?.flatMap(route => route.stops.map(stop => stop.name)))].sort(), [routes]);
  const destinations = useMemo(() => [...new Set(routes?.flatMap(route => {
    const from = boarding ? route.stops.findIndex(stop => stop.name === boarding) : 0;
    return from === -1 ? [] : route.stops.slice(from + 1).map(stop => stop.name);
  }))].sort(), [routes, boarding]);

  const minute = Math.floor(fleet.nowMs / 60_000);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const routesById = new Map(routes?.map((route) => [route.id, route]));
    const chosen = fleet.buses.filter((b) => {
      const route = b.routeId === null ? undefined : routesById.get(b.routeId);
      if (b.routeId === null || b.busStatus === 'disabled') return false;
      if (trip === 'live' && b.status !== 'LIVE') return false;
      if (trip === 'active' && !b.tripActive) return false;
      // Disabled buses were excluded above, so only the trip and schedule conditions remain here.
      if (trip === 'scheduled' && (b.tripActive || !route?.schedules.length)) return false;
      if (trip === 'inactive' && b.tripActive) return false;
      if (savedBusesOnly && !savedBuses.ids.has(b.busId)) return false;
      if (savedOnly && (b.routeId === null || !savedRoutes?.includes(b.routeId))) return false;
      if (boarding && !route?.stops.some((stop) => stop.name === boarding)) return false;
      if (destination && !route?.stops.some((stop, index) => stop.name === destination &&
        index > (boarding ? route.stops.findIndex(origin => origin.name === boarding) : 0))) return false;
      return matchesBus(b, route, q, isDemo);
    });
    if (sort === 'live') chosen.sort((a, b) => Number(b.status === 'LIVE') - Number(a.status === 'LIVE'));
    if (sort === 'saved') chosen.sort((a, b) =>
      Number(savedRoutes?.includes(b.routeId ?? -1) ?? false) - Number(savedRoutes?.includes(a.routeId ?? -1) ?? false));
    if (sort === 'departure') {
      const order = new Map(routes?.map((route) => {
        const next = nextDeparture([route], minute * 60_000, (scheduleId, date) => Boolean(service.data?.notices.some(
          notice => notice.scheduleId === scheduleId && notice.serviceDate === date && notice.status === 'cancelled')));
        return [route.id, next ? `${next.offset}:${next.schedule.departureTime}` : '9'];
      }));
      chosen.sort((a, b) => (order.get(a.routeId ?? -1) ?? '9').localeCompare(order.get(b.routeId ?? -1) ?? '9'));
    }
    return chosen;
  }, [fleet.buses, minute, service.data, routes, query, trip, savedRoutes, savedOnly, savedBusesOnly, savedBuses.ids, boarding, destination, sort, isDemo]);

  const commitSearch = () => {
    if (visible.length) rememberSearch(query);
  };
  const loading = routes === null && !routesError || (routes !== null && !fleet.loaded);
  const filterCount = [trip !== 'all', savedOnly, savedBusesOnly, boarding, destination, sort !== 'bus'].filter(Boolean).length;
  const filtersActive = Boolean(query || filterCount);

  const resetFilters = () => {
    setQuery(''); setParams({}); setSort('bus'); setSavedOnly(false); setBoarding(''); setDestination('');
  };

  return (
    <section className="nb-page" aria-labelledby="buses-title">
      <h1 id="buses-title" className="nb-page-title">Available Buses</h1>
      {!isDemo && <p>Find a bus and track your journey.</p>}
      <div className="nb-bus-search" role="search" aria-label="Filter buses">
        <label className="nb-field">
          <span>Search by bus, route or stop</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Bus number, route or stop"
            onBlur={commitSearch} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) commitSearch(); }} />
        </label>
        {!query && recentSearches.length > 0 && <div role="group" aria-label="Recent searches" className="nb-recent-searches">
          <strong>Recent</strong>
          {recentSearches.map(item => <button key={item} type="button" className="nb-btn"
            onClick={() => { setQuery(item); rememberSearch(item); }}>{item}</button>)}
          <button className="nb-link-btn" type="button" onClick={clearSearches}>Clear searches</button>
        </div>}
        <div>
          <button
            type="button"
            className="nb-bus-filter-toggle"
            aria-expanded={filtersOpen}
            aria-controls={`${filterId}-options`}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <span aria-hidden="true">{filtersOpen ? '▾' : '▸'}</span>
            Filters &amp; sorting{filterCount > 0 && ` (${filterCount} active)`}
          </button>
          <div id={`${filterId}-options`} className="nb-toolbar nb-toolbar-filters" hidden={!filtersOpen}>
            <div className="nb-field">
              <label htmlFor={`${filterId}-trip`}>Trip</label>
              <select id={`${filterId}-trip`} value={trip} onChange={(e) => setParams({
                ...(savedBusesOnly ? { saved: 'buses' } : {}),
                ...(e.target.value === 'all' ? {} : { trip: e.target.value })
              })}>
                <option value="all">All buses</option>
                <option value="live">Live buses</option>
                <option value="active">Trip in progress</option>
                <option value="scheduled">Scheduled buses</option>
                <option value="inactive">Not on a trip</option>
              </select>
            </div>
            <div className="nb-field"><label htmlFor={`${filterId}-boarding`}>Boarding stop</label><select id={`${filterId}-boarding`} value={boarding} onChange={(e) => { setBoarding(e.target.value); setDestination(''); }}>
              <option value="">Any stop</option>{stops.map((stop) => <option key={stop}>{stop}</option>)}
            </select></div>
            <div className="nb-field"><label htmlFor={`${filterId}-destination`}>Destination</label><select id={`${filterId}-destination`} value={destination} onChange={(e) => setDestination(e.target.value)}>
              <option value="">Any destination</option>{destinations.map((stop) => <option key={stop}>{stop}</option>)}
            </select></div>
            <div className="nb-field"><label htmlFor={`${filterId}-sort`}>Sort by</label><select id={`${filterId}-sort`} value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="bus">Bus number</option><option value="live">Live buses first</option>
              <option value="saved">Saved routes first</option><option value="departure">Earliest upcoming departure</option>
            </select></div>
            <div className="nb-filter-actions">
              {!isDemo && <label className="nb-check">
                <input type="checkbox" checked={savedBusesOnly} onChange={event => setParams({
                  ...(trip !== 'all' ? { trip } : {}),
                  ...(event.target.checked ? { saved: 'buses' } : {})
                })} />
                <span>Saved buses only</span>
              </label>}
              <label className="nb-check">
                <input type="checkbox" checked={savedOnly} disabled={!savedRoutes} onChange={(e) => setSavedOnly(e.target.checked)} />
                <span>Saved routes only</span>
              </label>
              <button type="button" className="nb-btn" disabled={!filtersActive} onClick={resetFilters}>Reset filters</button>
            </div>
          </div>
        </div>
      </div>

      {savedBusesOnly && <p>Saved buses on this browser · <button type="button"
        className="nb-link-btn" onClick={resetFilters}>Show all buses</button></p>}
      {savedBuses.error && <p role="alert">Could not update saved buses. Allow storage in this browser and try again.</p>}
      {sort === 'departure' && service.error && <p role="status">Cancellations are unavailable. Sorting by published timetable.</p>}
      {routesError && <p className="nb-alert nb-alert-error" role="alert">Buses could not load: {routesError}</p>}
      {fleet.error && fleet.loaded && !fleet.ok && <p className="nb-alert nb-alert-warn" role="status">{fleet.buses.length ? 'Could not refresh bus positions. Showing the last known values.' : 'Could not load buses. Retrying automatically.'}</p>}
      {savedRoutesError && <p className="nb-alert nb-alert-error" role="alert">{savedRoutesError}</p>}
      {loading && <p className="nb-loading-line" role="status">Loading buses…</p>}
      {fleet.ok && fleet.buses.length === 0 && <p className="nb-empty">Your college has no buses to display.</p>}
      {fleet.loaded && fleet.buses.length > 0 && visible.length === 0 && (
        <div className="nb-empty-state">
          <p className="nb-empty">{savedBusesOnly && savedBuses.ids.size === 0
            ? 'No saved buses yet. Show all buses and choose Save bus to keep a shortcut here.'
            : 'No buses match these filters.'}</p>
          {filtersActive && <button type="button" className="nb-btn" onClick={resetFilters}>Clear filters</button>}
        </div>
      )}

      {!isDemo && <div className="nb-route-actions" role="group" aria-label="Quick bus filters">
        {(['all', 'live', 'scheduled'] as const).map(value =>
          <button key={value} className="nb-btn" type="button" aria-pressed={trip === value}
            onClick={() => setParams({ ...(savedBusesOnly ? { saved: 'buses' } : {}), ...(value === 'all' ? {} : { trip: value }) })}>
            {{ all: 'All Buses', live: 'Live', scheduled: 'Scheduled' }[value]}
          </button>)}
        <button type="button" className="nb-btn" aria-pressed={savedBusesOnly}
          onClick={() => setParams({ ...(trip !== 'all' ? { trip } : {}), ...(!savedBusesOnly ? { saved: 'buses' } : {}) })}>
          Saved buses
        </button>
      </div>}
      {fleet.loaded && fleet.ok && <p role="status">{visible.length} matching buses</p>}
      <ul className="nb-card-grid" aria-label="Buses">
        {visible.map((b) => {
          const stopList = routes?.find((route) => route.id === b.routeId)?.stops ?? [];
          const isSaved = b.routeId !== null && (savedRoutes?.includes(b.routeId) ?? false);
          return (
            <BusCard
              key={b.busId}
              bus={b}
              stops={stopList}
              boarding={boarding}
              destination={destination}
              isSaved={isSaved}
              busSaved={savedBuses.ids.has(b.busId)}
              onToggleBus={() => savedBuses.toggle(b.busId)}
              savesReady={savedRoutes !== null && savingRoute === null}
              saving={savingRoute !== null && savingRoute === b.routeId}
              onToggleSaved={() => { if (b.routeId !== null) void toggleSavedRoute(b.routeId); }}
            />
          );
        })}
      </ul>
    </section>
  );
}

function BusCard({ bus: b, stops, boarding, destination, isSaved, busSaved, onToggleBus, savesReady, saving, onToggleSaved }: {
  bus: FleetBus;
  stops: StopLike[];
  boarding: string;
  destination: string;
  isSaved: boolean;
  busSaved: boolean;
  onToggleBus: () => void;
  savesReady: boolean;
  saving: boolean;
  onToggleSaved: () => void;
}) {
  const p = usePath();
  const isDemo = useIsDemo();
  const friendlyName = isDemo ? demoBusName(b.busId, b.busCode) : undefined;
  // Only an active, unfinished trip has a next stop. Only that one stop is highlighted.
  const nextName = b.tripActive && !b.completed ? b.nextStopName ?? null : null;
  const nextIndex = b.tripActive && !b.completed ? b.nextStopIndex : -1;
  // Loop routes can call at the same named stop twice. Prefer a current
  // dwell, then the next occurrence that still reaches the destination.
  const pickups = boarding ? stops.filter(stop => stop.name === boarding && (isDemo || !destination ||
    stops.some(end => end.position > stop.position && end.name === destination))) : [];
  const pickup = isDemo ? pickups[0] : pickups.find(stop => atStop(b, b.status, stop.position))
    ?? pickups.find(stop => !b.tripActive || stop.position >= b.nextStopIndex) ?? pickups.at(-1);
  const prediction = b.forecast?.stops.find(stop => stop.position === pickup?.position);
  const speed = b.status === 'LIVE' && b.position?.speedMps != null ? `${Math.round(b.position.speedMps * 3.6)} km/h` : 'Unavailable';
  const tripState = b.tripActive ? (b.completed ? 'Route complete' : 'In progress') : 'Not on a trip';
  const hasCapacity = b.capacity != null && b.capacity > 0;
  const seatsText = `${b.passengerCount ?? 'Unreported'} / ${b.capacity ?? 'Unknown'}`;

  return (
    <li className="nb-card nb-bus-card">
      <div className="nb-bus-card-head">
        {!isDemo && <Icon name="bus" />}
        <div>
          <h2 className="nb-card-title">{friendlyName ?? b.busCode}</h2>
          {friendlyName && <small className="nb-muted">Bus {b.busCode}</small>}
          <p className="nb-bus-card-route">{b.routeName}</p>
        </div>
        <StatusBadge status={b.status} />
        {!isDemo && <button type="button" className="nb-btn" aria-label={`Save bus ${b.busCode} on this browser`} aria-pressed={busSaved} onClick={onToggleBus}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 3h12v18l-6-4-6 4z" stroke="currentColor" strokeWidth="2" fill={busSaved ? 'currentColor' : 'none'} />
          </svg>
        </button>}
      </div>

      <p className="nb-bus-next">
        {nextName ? <>Next stop: <strong>{nextName}</strong></> : b.completed && b.tripActive ? 'Route complete' : 'No next stop yet'}
        {nextName && <span className="nb-bus-eta"> · ETA {isDemo ? etaLabel(b, b.status) : stopArrival(b, b.status)}</span>}
      </p>
      {pickup && <p className="nb-pickup"><strong>{pickup.name}</strong>
        {!isDemo ? stopArrival(b, b.status, pickup.position) : pickup.position < nextIndex || (b.tripActive && b.completed) ? 'Already passed' : prediction
          ? arrivalLabel(prediction.etaS, prediction.uncertaintyS) : 'No reliable ETA yet'}</p>}
      {b.routeId !== null && (
        <Link className="nb-btn nb-btn-yellow nb-track-bus" to={p(`/student?route=${b.routeId}&bus=${b.busId}#live-panel`)}>
          <Icon name="pin" size={18} /> View Live Map &amp; Details
        </Link>
      )}

      <p className="nb-bus-meta">Last GPS fix {b.position ? formatKolkataTime(b.position.recordedAt) : 'none yet'}</p>
      <details>
        <summary>Bus details · {stops.length} stops</summary>
        <dl className="nb-bus-facts">
          <div><dt>Driver</dt><dd>{b.driverName ?? 'Unassigned'}</dd></div>
          <div><dt>Trip</dt><dd>{tripState}</dd></div>
          <div>
            <dt>Seats</dt>
            <dd>
              {seatsText}
              {b.passengerCount != null && hasCapacity && (
                <meter className="nb-seat-meter" min={0} max={b.capacity ?? 0} value={Math.min(b.passengerCount, b.capacity ?? 0)} aria-label={`Seats occupied on ${b.busCode}`}>
                  {b.passengerCount} of {b.capacity}
                </meter>
              )}
            </dd>
          </div>
          <div><dt>Speed</dt><dd>{speed}</dd></div>
        </dl>

        <p className="nb-bus-meta">
          Registration {b.registrationNumber ?? 'unpublished'}
        </p>

        {stops.length > 0 && (
          <ol className="nb-trip-route" aria-label={`Stops for ${b.busCode}`}>
            {stops.map((stop) => {
              const here = !isDemo && atStop(b, b.status, stop.position);
              const maybeAtStop = !isDemo && b.tripActive && !b.completed && b.status !== 'LIVE' && stop.position === b.nextStopIndex - 1;
              const passed = !here && !maybeAtStop && (stop.position < nextIndex || (!isDemo && b.tripActive && b.completed));
              const isNext = stop.position === nextIndex;
              return (
                <li key={stop.position} className={isNext ? 'is-next' : undefined} aria-current={here || (isNext && b.atStopPosition == null) ? 'step' : undefined}>
                  {stop.name}
                  {here ? <span className="nb-stop-tag">At stop</span> : maybeAtStop ? <span className="nb-stop-tag">Last reached</span> : passed && <span className="nb-stop-tag">Passed</span>}
                  {isNext && <span className="nb-stop-tag">Next</span>}
                </li>
              );
            })}
          </ol>
        )}
      </details>
      <div className="nb-card-actions">
        {b.tripActive && b.status === 'LIVE' && b.tripId && (
          <Link className="nb-btn" to={p(`/student/chat?trip=${b.tripId}`)}>Open Bus Chat</Link>
        )}
        {b.routeId !== null && (
          <button type="button" className="nb-btn" aria-pressed={isSaved} disabled={!savesReady || saving} onClick={onToggleSaved}>
            {isSaved ? 'Saved route' : 'Save route'}<span className="sr-only"> for {b.routeName}</span>
          </button>
        )}
        {b.routeId !== null && (
          <Link className="nb-btn" to={p(`/student/routes/${b.routeId}`)}>
            View route <span className="sr-only">for {b.routeName}</span>
          </Link>
        )}
      </div>
    </li>
  );
}
