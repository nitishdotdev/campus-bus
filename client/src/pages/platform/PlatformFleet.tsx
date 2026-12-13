import { arrivalLabel } from '../../lib/currentForecast';
import { lazy, Suspense, useEffect, useState } from 'react';
import { formatKolkataDateTime, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api, ApiError } from '../../lib/api';
import { useLiveBuses } from '../../lib/live';
import { isValidPoint } from '../../lib/mapGeometry';
import { usePlatformAuth } from '../../lib/platformAuth';
import type { CollegeStatus } from '../../lib/platform';
import { Modal } from '../../components/platform/Modal';

const FleetMap = lazy(() => import('../../components/admin/FleetMap').then((module) => ({ default: module.FleetMap })));
const PAGE_SIZE = 25;
const trackingLabels: Record<TrackingStatus, string> = {
  LIVE: 'Live', DEGRADED: 'Degraded', STALE: 'Stale', OFFLINE: 'Offline',
  SCHEDULED: 'No active trip', UNKNOWN: 'No accepted GPS fix'
};

interface Catalog {
  colleges: { id: number; name: string; status: CollegeStatus }[];
  buses: { id: number; collegeId: number }[];
  routes: { id: number; collegeId: number; code: string; name: string }[];
}

function hasPosition(bus: BusLive): boolean {
  return bus.position !== null && isValidPoint(bus.position.lat, bus.position.lng);
}

export function FleetSection() {
  const { reportError } = usePlatformAuth();
  const { buses, connected, loaded, error, statusOf } = useLiveBuses({ kind: 'platformFleet' });
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [collegeId, setCollegeId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailsId, setDetailsId] = useState<number | null>(null);
  const [fitToken, setFitToken] = useState(0);

  useEffect(() => {
    let active = true;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const data = await api<Catalog>('GET', '/api/super-admin/fleet/catalog');
        if (active) {
          setCatalog(data);
          setCatalogError(null);
        }
      } catch (err) {
        if (active && !reportError(err)) {
          setCatalogError(err instanceof ApiError ? err.message : 'Fleet filters could not be loaded.');
        }
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    return () => { active = false; clearInterval(timer); };
  }, [reportError]);

  const collegeById = new Map(catalog?.colleges.map((college) => [college.id, college]));
  const busCollege = new Map(catalog?.buses.map((bus) => [bus.id, bus.collegeId]));
  const collegeOf = (bus: BusLive) => collegeById.get(busCollege.get(bus.busId) ?? 0);
  const inService = (bus: BusLive) => bus.busStatus === 'active' && collegeOf(bus)?.status === 'active';
  const tracking = (bus: BusLive) => statusOf(hasPosition(bus) ? bus : { ...bus, position: null });
  const label = (bus: BusLive) => trackingLabels[tracking(bus)];
  const query = search.trim().toLocaleLowerCase();
  const filtered = buses.filter((bus) =>
    (!collegeId || busCollege.get(bus.busId) === Number(collegeId)) &&
    (!routeId || bus.routeId === Number(routeId)) &&
    (!status || (inService(bus) ? 'active' : 'inactive') === status || tracking(bus) === status) &&
    (!query || [bus.busCode, bus.registrationNumber, bus.driverName, collegeOf(bus)?.name, bus.routeCode]
      .some((value) => value?.toLocaleLowerCase().includes(query)))
  );
  const pageOffset = Math.min(offset, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1) * PAGE_SIZE);
  const mapped = filtered.filter(hasPosition);
  const details = buses.find((bus) => bus.busId === detailsId);
  const trips = filtered.filter(bus => bus.tripActive);
  const counts = { LIVE: 0, DEGRADED: 0, STALE: 0, UNKNOWN: 0, OFFLINE: 0, SCHEDULED: 0 };
  for (const bus of trips) counts[tracking(bus)]++;
  const totals = [
    ['Registered', filtered.length], ['Active', filtered.filter(inService).length],
    ['Inactive', filtered.filter(bus => !inService(bus)).length],
    ['Trips running', trips.length], ['Live ETAs', trips.filter(bus => bus.forecast).length],
    ['Live', counts.LIVE], ['Degraded', counts.DEGRADED], ['Stale', counts.STALE],
    ['No fix', counts.UNKNOWN], ['Offline', counts.OFFLINE]
  ] as const;

  return (
    <section className="sa-platform-fleet" aria-labelledby="platform-fleet-title">
      <h2 id="platform-fleet-title">Platform fleet</h2>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {catalogError && <p className="alert alert-error" role="alert">{catalogError}</p>}
      {(!loaded || !catalog) && <p role="status">Loading fleet…</p>}
      {loaded && catalog && <>
        <p role="status">{connected ? 'Live connection' : 'Live connection offline. Refreshing from the server.'}</p>
        {(collegeId || routeId || status || search) && <p>
          Showing {filtered.length} of {buses.length} buses · Totals reflect filters{' '}
          <button className="btn" type="button" onClick={() => {
            setCollegeId(''); setRouteId(''); setStatus(''); setSearch(''); setOffset(0);
          }}>Clear filters</button>
        </p>}
        <ul className="sa-tiles" aria-label="Fleet totals">
          {totals.map(([name, value]) => <li key={name} className="card sa-tile">
            <span className="sa-tile-value">{value}</span><span className="sa-tile-label">{name}</span>
          </li>)}
        </ul>
        <div className="sa-toolbar">
          <label className="field">Search fleet<input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} /></label>
          <label className="field">College<select value={collegeId} onChange={(e) => { setCollegeId(e.target.value); setRouteId(''); setOffset(0); }}>
            <option value="">All colleges</option>
            {catalog.colleges.map((college) => <option key={college.id} value={college.id}>{college.name}</option>)}
          </select></label>
          <label className="field">Route<select value={routeId} onChange={(e) => { setRouteId(e.target.value); setOffset(0); }}>
            <option value="">All routes</option>
            {catalog.routes.filter((route) => !collegeId || route.collegeId === Number(collegeId)).map((route) =>
              <option key={route.id} value={route.id}>{route.code} · {route.name} ({collegeById.get(route.collegeId)?.name})</option>
            )}
          </select></label>
          <label className="field">Bus status<select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
            <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
            {Object.entries(trackingLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
        </div>
        <section className="card" aria-labelledby="platform-fleet-map">
          <h3 id="platform-fleet-map">Global live map</h3>
          <p>{mapped.length} on map · {filtered.length - mapped.length} without a valid GPS position</p>
          <button type="button" className="btn" disabled={!mapped.length} onClick={() => setFitToken((value) => value + 1)}>Fit buses on map</button>
          <Suspense fallback={<p role="status">Loading map…</p>}>
            <FleetMap buses={mapped} statusOf={tracking} routes={[]} selectedId={selectedId} onSelect={setSelectedId}
              describeBus={(bus) => `${bus.busCode} · ${collegeOf(bus)?.name ?? `Bus ID ${bus.busId}`}`}
              onOpenDetails={setDetailsId} fitToken={fitToken} label="Platform fleet map" />
          </Suspense>
        </section>
        <section className="card" aria-labelledby="platform-bus-directory">
          <h3 id="platform-bus-directory">Bus directory</h3>
          {!filtered.length && <p>No registered buses match these filters.</p>}
          <ul className="sa-list">
            {filtered.slice(pageOffset, pageOffset + PAGE_SIZE).map((bus) => {
              const college = collegeOf(bus);
              return <li key={bus.busId}>
                <button type="button" className="btn" onClick={() => setDetailsId(bus.busId)}>{bus.busCode} details</button>{' '}
                {college?.name ?? 'College loading'} · {bus.routeCode ?? 'No route'} · {inService(bus) ? 'Active' : 'Inactive'} · {label(bus)}
                {college && college.status !== 'active' && <> · College {college.status}</>}
              </li>;
            })}
          </ul>
          {filtered.length > PAGE_SIZE && <nav className="sa-pager" aria-label="Fleet directory pagination">
            <button type="button" className="btn" disabled={pageOffset === 0} onClick={() => setOffset(pageOffset - PAGE_SIZE)}>Previous</button>
            <span>{pageOffset + 1}–{Math.min(pageOffset + PAGE_SIZE, filtered.length)} of {filtered.length}</span>
            <button type="button" className="btn" disabled={pageOffset + PAGE_SIZE >= filtered.length} onClick={() => setOffset(pageOffset + PAGE_SIZE)}>Next</button>
          </nav>}
        </section>
      </>}
      {details && <Modal title={`Bus ${details.busCode}`} onClose={() => setDetailsId(null)}>
        <dl className="sa-counts sa-bus-facts">
          <div><dt>College</dt><dd>{collegeOf(details)?.name ?? 'College loading'} ({collegeOf(details)?.status ?? 'unknown'})</dd></div>
          <div><dt>Bus status</dt><dd>{inService(details) ? 'Active' : 'Inactive'}</dd></div>
          <div><dt>Registration</dt><dd>{details.registrationNumber ?? 'Unrecorded'}</dd></div>
          <div><dt>Capacity</dt><dd>{details.capacity}</dd></div>
          <div><dt>Assigned driver</dt><dd>{details.driverName ?? 'Unassigned'}</dd></div>
          <div><dt>Current route</dt><dd>{details.routeCode ?? 'Unassigned'}</dd></div>
          <div><dt>ETA</dt><dd>{arrivalLabel(details.etaToNextStopS, details.etaUncertaintyS)}</dd></div>
          <div><dt>Next stop</dt><dd>{details.nextStopName ?? (details.completed ? 'Route complete' : 'Unavailable')}</dd></div>
          <div><dt>Trip</dt><dd>{details.tripActive ? 'Running' : 'No active trip'}</dd></div>
          <div><dt>Last reported speed</dt><dd>{hasPosition(details) && details.position?.speedMps != null
            ? `${Math.round(details.position.speedMps * 3.6)} km/h` : 'Unavailable'}</dd></div>
          <div><dt>Last accepted GPS update</dt><dd>{hasPosition(details) && details.position
            ? formatKolkataDateTime(details.position.receivedAt) : 'No accepted GPS fix'}</dd></div>
          <div><dt>Tracking freshness</dt><dd>{label(details)}</dd></div>
        </dl>
      </Modal>}
    </section>
  );
}
