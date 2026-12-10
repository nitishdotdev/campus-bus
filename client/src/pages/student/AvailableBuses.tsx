import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { etaLabel, nextDeparture, useAccessibleFleet } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';
import { Icon } from '../../components/student/Icons';
import { useApiData } from '../../lib/useApiData';
import { api } from '../../lib/api';
import { StatusBadge } from '../../components/StatusBadge';

type TripFilter = 'all' | 'live' | 'active' | 'scheduled' | 'inactive';
type FleetBus = ReturnType<typeof useAccessibleFleet>['buses'][number];
type StopLike = { name: string; position: number };

export function AvailableBusesPage() {
  const { routes, routesError } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const [query, setQuery] = useState('');
  const [params, setParams] = useSearchParams();
  const trip = (params.get('trip') ?? 'all') as TripFilter;
  const [sort, setSort] = useState('bus');
  const [savedOnly, setSavedOnly] = useState(false);
  const [boarding, setBoarding] = useState('');
  const [destination, setDestination] = useState('');
  const saved = useApiData<{ routeIds: number[] }>('/api/saved-routes');
  const [savingRoute, setSavingRoute] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const stops = [...new Set(routes?.flatMap((route) => route.stops.map((stop) => stop.name)))].sort();
  const destinations = [...new Set(routes?.flatMap((route) => route.stops.at(-1)?.name ?? []))].sort();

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
      if (savedOnly && (b.routeId === null || !saved.data?.routeIds.includes(b.routeId))) return false;
      if (boarding && !route?.stops.some((stop) => stop.name === boarding)) return false;
      if (destination && route?.stops.at(-1)?.name !== destination) return false;
      if (!q) return true;
      return [b.busCode, b.registrationNumber ?? '', b.routeName, route?.code ?? '', ...(route?.stops.map((stop) => stop.name) ?? [])]
        .some((value) => value.toLowerCase().includes(q));
    });
    if (sort === 'live') chosen.sort((a, b) => Number(b.status === 'LIVE') - Number(a.status === 'LIVE'));
    if (sort === 'saved') chosen.sort((a, b) =>
      Number(saved.data?.routeIds.includes(b.routeId ?? -1) ?? false) - Number(saved.data?.routeIds.includes(a.routeId ?? -1) ?? false));
    if (sort === 'departure') {
      const order = new Map(routes?.map((route) => {
        const next = nextDeparture([route]);
        return [route.id, next ? `${next.offset}:${next.schedule.departureTime}` : '9'];
      }));
      chosen.sort((a, b) => (order.get(a.routeId ?? -1) ?? '9').localeCompare(order.get(b.routeId ?? -1) ?? '9'));
    }
    return chosen;
  }, [fleet.buses, routes, query, trip, saved.data, savedOnly, boarding, destination, sort]);

  const loading = routes === null && !routesError || (routes !== null && !fleet.loaded);
  const filtersActive = Boolean(query || trip !== 'all' || savedOnly || boarding || destination || sort !== 'bus');

  const resetFilters = () => {
    setQuery(''); setParams({}); setSort('bus'); setSavedOnly(false); setBoarding(''); setDestination('');
  };

  // One saved-route list serves every card. Each card only reports its own toggle.
  const toggleSaved = async (routeId: number, isSaved: boolean) => {
    setSavingRoute(routeId);
    setSaveError(null);
    try {
      await api(isSaved ? 'DELETE' : 'PUT', `/api/saved-routes/${routeId}`);
      saved.reload();
    } catch (failure) {
      setSaveError(failure instanceof Error ? failure.message : 'Could not update saved routes.');
    } finally {
      setSavingRoute(null);
    }
  };

  return (
    <section className="nb-page" aria-labelledby="buses-title">
      <h1 id="buses-title" className="nb-page-title">Available Buses</h1>
      <p className="nb-muted">Buses on routes open to you. Positions update every few seconds while the page is open.</p>

      <div className="nb-toolbar nb-toolbar-filters" role="search" aria-label="Filter buses">
        <label className="nb-field">
          <span>Search by bus or route</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. CB-01" />
        </label>
        <label className="nb-field">
          <span>Trip</span>
          <select value={trip} onChange={(e) => setParams(e.target.value === 'all' ? {} : { trip: e.target.value })}>
            <option value="all">All buses</option>
            <option value="live">Live buses</option>
            <option value="active">Trip in progress</option>
            <option value="scheduled">Scheduled buses</option>
            <option value="inactive">Not on a trip</option>
          </select>
        </label>
        <label className="nb-field"><span>Boarding stop</span><select value={boarding} onChange={(e) => setBoarding(e.target.value)}>
          <option value="">Any stop</option>{stops.map((stop) => <option key={stop}>{stop}</option>)}
        </select></label>
        <label className="nb-field"><span>Destination</span><select value={destination} onChange={(e) => setDestination(e.target.value)}>
          <option value="">Any destination</option>{destinations.map((stop) => <option key={stop}>{stop}</option>)}
        </select></label>
        <label className="nb-field"><span>Sort by</span><select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="bus">Bus number</option><option value="live">Live buses first</option>
          <option value="saved">Saved routes first</option><option value="departure">Earliest upcoming departure</option>
        </select></label>
        <div className="nb-filter-actions">
          <label className="nb-check">
            <input type="checkbox" checked={savedOnly} disabled={!saved.data} onChange={(e) => setSavedOnly(e.target.checked)} />
            <span>Saved routes only</span>
          </label>
          <button type="button" className="nb-btn" disabled={!filtersActive} onClick={resetFilters}>Reset filters</button>
        </div>
      </div>

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Buses could not load: {routesError}</p>}
      {fleet.error && fleet.loaded && !fleet.ok && <p className="nb-alert nb-alert-warn" role="status">Could not refresh bus positions. Showing the last known values.</p>}
      {saveError && <p className="nb-alert nb-alert-error" role="alert">{saveError}</p>}
      {loading && <p className="nb-loading-line" role="status">Loading buses…</p>}
      {fleet.loaded && fleet.buses.length === 0 && <p className="nb-empty">Your college has no buses to display.</p>}
      {fleet.loaded && fleet.buses.length > 0 && visible.length === 0 && (
        <div className="nb-empty-state">
          <p className="nb-empty">No buses match these filters.</p>
          {filtersActive && <button type="button" className="nb-btn" onClick={resetFilters}>Clear filters</button>}
        </div>
      )}

      {fleet.loaded && fleet.ok && <p role="status">{visible.length} matching buses</p>}
      <ul className="nb-card-grid" aria-label="Buses">
        {visible.map((b) => {
          const stopList = routes?.find((route) => route.id === b.routeId)?.stops ?? [];
          const isSaved = b.routeId !== null && (saved.data?.routeIds.includes(b.routeId) ?? false);
          return (
            <BusCard
              key={b.busId}
              bus={b}
              stops={stopList}
              isSaved={isSaved}
              savesReady={saved.data !== null}
              saving={savingRoute !== null && savingRoute === b.routeId}
              onToggleSaved={() => { if (b.routeId !== null) void toggleSaved(b.routeId, isSaved); }}
            />
          );
        })}
      </ul>
    </section>
  );
}

function BusCard({ bus: b, stops, isSaved, savesReady, saving, onToggleSaved }: {
  bus: FleetBus;
  stops: StopLike[];
  isSaved: boolean;
  savesReady: boolean;
  saving: boolean;
  onToggleSaved: () => void;
}) {
  // Only an active, unfinished trip has a next stop. Only that one stop is highlighted.
  const nextName = b.tripActive && !b.completed ? b.nextStopName ?? null : null;
  const nextIndex = nextName ? stops.findIndex((stop) => stop.name === nextName) : -1;
  const speed = b.status === 'LIVE' && b.position?.speedMps != null ? `${Math.round(b.position.speedMps * 3.6)} km/h` : 'Unavailable';
  const tripState = b.tripActive ? (b.completed ? 'Route complete' : 'In progress') : 'Not on a trip';
  const hasCapacity = b.capacity != null && b.capacity > 0;
  const seatsText = `${b.passengerCount ?? 'Unreported'} / ${b.capacity ?? 'Unknown'}`;

  return (
    <li className="nb-card nb-bus-card">
      <div className="nb-bus-card-head">
        <div>
          <h2 className="nb-card-title">{b.busCode}</h2>
          <p className="nb-bus-card-route">{b.routeName}</p>
        </div>
        <StatusBadge status={b.status} />
      </div>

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

      <p className="nb-bus-next">
        {nextName ? <>Next stop: <strong>{nextName}</strong></> : b.completed && b.tripActive ? 'Route complete' : 'No next stop yet'}
        {b.tripActive && <span className="nb-bus-eta"> · ETA {etaLabel(b, b.status)}</span>}
      </p>
      <p className="nb-bus-meta">
        Registration {b.registrationNumber ?? 'unpublished'} · Last GPS fix {b.position ? formatKolkataTime(b.position.receivedAt) : 'none yet'}
      </p>

      {stops.length > 0 && (
        <ol className="nb-trip-route" aria-label={`Stops for ${b.busCode}`}>
          {stops.map((stop, index) => {
            const isNext = index === nextIndex;
            return (
              <li key={stop.position} className={isNext ? 'is-next' : undefined} aria-current={isNext ? 'step' : undefined}>
                {stop.name}
                {isNext && <span className="nb-stop-tag">Next</span>}
              </li>
            );
          })}
        </ol>
      )}

      <div className="nb-card-actions">
        {b.routeId !== null && (
          <Link className="nb-btn nb-btn-yellow" to={`/student?route=${b.routeId}&bus=${b.busId}#live-panel`}>
            <Icon name="pin" size={18} /> View Live Map &amp; Details
          </Link>
        )}
        {b.tripActive && b.status === 'LIVE' && b.tripId && (
          <Link className="nb-btn" to={`/student/chat?trip=${b.tripId}`}>Open Bus Chat</Link>
        )}
        {b.routeId !== null && (
          <button type="button" className="nb-btn" aria-pressed={isSaved} disabled={!savesReady || saving} onClick={onToggleSaved}>
            {isSaved ? 'Saved route' : 'Save route'}<span className="sr-only"> for {b.routeName}</span>
          </button>
        )}
        {b.routeId !== null && (
          <Link className="nb-btn" to={`/student/routes/${b.routeId}`}>
            View route <span className="sr-only">for {b.routeName}</span>
          </Link>
        )}
      </div>
    </li>
  );
}
