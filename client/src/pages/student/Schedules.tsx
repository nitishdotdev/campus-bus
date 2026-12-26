import { formatKolkataDateTime } from '@campusbus/shared';
import { ServiceNoticeList, useServiceNotices } from '../../components/ServiceNotices';
import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { daysLabel, ISO_DAY_SHORT, kolkataIsoWeekday, useAccessibleFleet } from '../../lib/studentData';
import { useApiData } from '../../lib/useApiData';
import { useStudent } from '../../components/student/StudentLayout';
import { useIsDemo, usePath } from '../../lib/rolePath';

interface LinkedTrip {
  id: number;
  scheduleId: number;
  status: 'active' | 'ended';
  busId: number;
  routeId: number;
  serviceDate: string;
}

function serviceTime(now: number) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

export function SchedulesPage() {
  const p = usePath();
  const demo = useIsDemo();
  const filterId = useId();
  // Keep the demo’s desktop toolbar expanded.
  const [filtersOpen, setFiltersOpen] = useState(() =>
    demo && typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches
  );
  const { routes, routesError, cachedAt, savedRoutes, savedRoutesError } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const linked = useApiData<{ trips: LinkedTrip[] }>('/api/scheduled-trips');
  const { reload: reloadLinked, invalidate: invalidateLinked } = linked;
  useEffect(() => {
    const reloadIfVisible = () => {
      if (document.visibilityState === 'visible') reloadLinked();
    };
    const poll = window.setInterval(reloadIfVisible, 15_000);
    let wasVisible = document.visibilityState === 'visible';
    const handleVisibilityChange = () => {
      const visible = document.visibilityState === 'visible';
      if (visible && !wasVisible) invalidateLinked();
      wasVisible = visible;
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [reloadLinked, invalidateLinked]);
  const [period, setPeriod] = useState('weekly');
  const [query, setQuery] = useState('');
  const [params, setParams] = useSearchParams();
  const routeFilter = params.get('route') ?? '';
  const setRouteFilter = (route: string) => setParams(route ? { route } : {}, { replace: true, preventScrollReset: true });
  const [busFilter, setBusFilter] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const notices = useServiceNotices();
  const [stopFilter, setStopFilter] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const now = fleet.nowMs;
  const today = kolkataIsoWeekday(now);
  const clock = serviceTime(now);
  const dateWeekday = dateFilter ? kolkataIsoWeekday(Date.parse(`${dateFilter}T12:00:00+05:30`)) : null;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }), []);
  const todayDate = dateFormat.format(now);
  const dates = useMemo(() => Array.from({ length: 14 }, (_, day) =>
    dateFormat.format(Date.parse(`${todayDate}T12:00:00+05:30`) + day * 86_400_000)), [dateFormat, todayDate]);
  const routeList = useMemo(() => routes ?? [], [routes]);

  const rows = useMemo(() => {
    const search = query.trim().toLowerCase();
    return routeList.flatMap((route) => {
      if (routeFilter && String(route.id) !== routeFilter) return [];
      if (savedOnly && !savedRoutes?.includes(route.id)) return [];
      if (stopFilter && !route.stops.some((stop) => stop.name === stopFilter)) return [];
      const assigned = fleet.buses.filter((bus) => bus.routeId === route.id && bus.busStatus !== 'disabled');
      if (busFilter && !assigned.some((bus) => String(bus.busId) === busFilter)) return [];
      if (search && ![route.name, route.code, ...route.stops.map((stop) => stop.name), ...assigned.map((bus) => bus.busCode)]
        .some((name) => name.toLowerCase().includes(search))) return [];
      return route.schedules.flatMap((schedule) => {
        if (dateWeekday !== null && !schedule.days.includes(dateWeekday)) return [];
        if (dayFilter && !schedule.days.includes(Number(dayFilter))) return [];
        if (period === 'today' && !schedule.days.includes(today)) return [];
        if (dateFilter && period === 'today' && dateFilter !== todayDate) return [];
        if (dateWeekday !== null && dayFilter && dateWeekday !== Number(dayFilter)) return [];
        if (period === 'today' && dayFilter && today !== Number(dayFilter)) return [];
        const offset = dates.findIndex((serviceDay, day) => {
          const weekday = (today - 1 + day) % 7 + 1;
          if ((dateFilter && serviceDay !== dateFilter) || (dayFilter && weekday !== Number(dayFilter))) return false;
          if (period === 'today' && day > 0) return false;
          if (linked.data?.trips.some(trip => trip.scheduleId === schedule.id && trip.serviceDate === serviceDay)) return false;
          return schedule.days.includes(weekday) && (day > 0 || schedule.departureTime >= clock)
            && !notices.data?.notices.some((notice) => notice.status === 'cancelled' && notice.scheduleId === schedule.id && notice.serviceDate === serviceDay);
        });
        if (period === 'upcoming' && offset < 0) return [];
        return [{ route, schedule, assigned, offset }];
      });
    }).sort((a, b) => (period === 'upcoming' ? a.offset - b.offset : 0)
      || a.schedule.departureTime.localeCompare(b.schedule.departureTime)
      || a.route.name.localeCompare(b.route.name));
  }, [routeList, query, routeFilter, busFilter, dayFilter, stopFilter, savedOnly, savedRoutes, fleet.buses, period, today, clock, dateFilter, dateWeekday, todayDate, dates, notices.data, linked.data]);
  const next = rows.filter((row) => row.offset >= 0).reduce<typeof rows[number] | undefined>(
    (best, row) => !best || row.offset < best.offset ||
      (row.offset === best.offset && row.schedule.departureTime < best.schedule.departureTime) ? row : best, undefined
  );
  const stops = useMemo(() => [...new Set(routeList.flatMap(route => route.stops.map(stop => stop.name)))].sort(), [routeList]);
  const extraFilterCount = [routeFilter, busFilter, dayFilter, stopFilter, savedOnly].filter(Boolean).length;

  const savedFilter = <label className="nb-check"><input type="checkbox" checked={savedOnly} disabled={!savedRoutes} onChange={(e) => setSavedOnly(e.target.checked)} /> <span>Saved routes only</span></label>;

  return (
    <section className="nb-page" aria-labelledby="schedules-title">
      <h1 id="schedules-title" className="nb-page-title">Schedules</h1>
      {!demo && <p>View bus timings, routes and operating days.</p>}
      {period === 'upcoming' && <p className="nb-muted">Upcoming departures cover the next 14 days.</p>}
      {routeFilter && routes && <div className="nb-route-actions">
        <strong>{routes.find(route => String(route.id) === routeFilter)?.name ?? 'Route unavailable'}</strong>
        <button type="button" className="nb-link-btn" onClick={() => setRouteFilter('')}>Show all routes</button>
      </div>}
      {cachedAt !== null && <p role="status" className="nb-alert nb-alert-warn">
        Cached timetable · Updated {formatKolkataDateTime(cachedAt)} IST. Trips and service changes may be out of date.
      </p>}
      <div className="nb-bus-search" role="search" aria-label="Filter schedules">
        <div className="nb-toolbar nb-toolbar-filters">
          <div className="nb-field"><label htmlFor={`${filterId}-view`}>View</label><select id={`${filterId}-view`} value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="weekly">Weekly schedules</option><option value="today">Today</option><option value="upcoming">Upcoming departures</option>
          </select></div>
          <label className="nb-field"><span>Search</span><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <label className="nb-field"><span>Service date</span><input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} /></label>
        </div>
        <div className="nb-schedule-filters">
          {!demo && savedFilter}
          <button type="button" className="nb-bus-filter-toggle" aria-expanded={filtersOpen}
            aria-controls={`${filterId}-extra`} onClick={() => setFiltersOpen(open => !open)}>
            <span aria-hidden="true">{filtersOpen ? '▾' : '▸'}</span>
            Filters{extraFilterCount > 0 && ` (${extraFilterCount} active)`}
          </button>
          <div id={`${filterId}-extra`} className="nb-toolbar nb-toolbar-filters" hidden={!filtersOpen}>
            <div className="nb-field"><label htmlFor={`${filterId}-route`}>Route</label><select id={`${filterId}-route`} value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
              <option value="">All routes</option>{routeList.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}
            </select></div>
            <div className="nb-field"><label htmlFor={`${filterId}-bus`}>Bus</label><select id={`${filterId}-bus`} value={busFilter} onChange={(e) => setBusFilter(e.target.value)}>
              <option value="">All buses</option>{fleet.buses.map((bus) => <option key={bus.busId} value={bus.busId}>{bus.busCode}</option>)}
            </select></div>
            <div className="nb-field"><label htmlFor={`${filterId}-day`}>Day</label><select id={`${filterId}-day`} value={dayFilter} onChange={(e) => setDayFilter(e.target.value)}>
              <option value="">Any day</option>{ISO_DAY_SHORT.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}
            </select></div>
            <div className="nb-field"><label htmlFor={`${filterId}-stop`}>Boarding stop</label><select id={`${filterId}-stop`} value={stopFilter} onChange={(e) => setStopFilter(e.target.value)}>
              <option value="">Any stop</option>{stops.map((stop) => <option key={stop}>{stop}</option>)}
            </select></div>

            {demo && savedFilter}
            <button className="nb-btn" type="button" onClick={() => {
              setPeriod('weekly'); setQuery(''); setRouteFilter(''); setBusFilter('');
              setDayFilter(''); setDateFilter(''); setStopFilter(''); setSavedOnly(false);
            }}>Reset filters</button>
          </div>
        </div>
      </div>
      {cachedAt === null && next && notices.data && !notices.error && <p className={demo ? "nb-tag nb-tag-yellow" : "nb-next-service"}>Next published departure · {next.route.name} · {next.offset === 0 ? 'Today' : ISO_DAY_SHORT[(today - 1 + next.offset) % 7]} at {next.schedule.departureTime}{next.offset > 0 && ` · ${dates[next.offset]}`}{!demo && <> IST
        <Link className="nb-btn nb-btn-yellow" to={p(`/student/routes/${next.route.id}`)}>View on map</Link></>}
      </p>}
      <ServiceNoticeList service={notices} routeId={routeFilter ? Number(routeFilter) : undefined} />
      {fleet.error && <p className="nb-alert nb-alert-warn" role="status">Current bus assignments are unavailable.</p>}
      {savedRoutesError && <p className="nb-alert nb-alert-warn" role="status">Saved routes filter is unavailable: {savedRoutesError}</p>}
      {routesError && !routes && <p className="nb-alert nb-alert-error" role="alert">Schedules could not load: {routesError}</p>}
      {linked.error && <p className="nb-alert nb-alert-warn" role="status">Linked trip status is unavailable.</p>}
      {routes === null && !routesError && <p className="nb-loading-line" role="status">Loading schedules…</p>}
      {routes !== null && rows.length === 0 && <p className="nb-empty">No scheduled departures match these filters.</p>}
      {!demo && rows.length > 0 && <div className="nb-timetable-labels" aria-hidden="true">
        <span>Departure (IST)</span><span>Route</span><span>Days / date</span><span>Direction</span><span>Details</span>
      </div>}
      <ul className="nb-card-grid nb-schedule-grid">
        {rows.map(({ route, schedule, assigned, offset }) => {
          const serviceDate = dateFilter || (period === 'upcoming' ? dates[offset] : todayDate);
          const trips = linked.data?.trips.filter((trip) => trip.scheduleId === schedule.id && trip.serviceDate === serviceDate) ?? [];
          const status = notices.data?.notices.find((notice) => notice.scheduleId === schedule.id && notice.serviceDate === serviceDate);
          return (
            <li key={schedule.id} className="nb-card nb-schedule-card">
              <h2 className="nb-card-title">{route.name}</h2>
              <p className="nb-schedule-time"><strong>{schedule.departureTime} IST</strong> {demo && (period === 'upcoming' ? serviceDate : daysLabel(schedule.days))}</p>
              {!demo && <span className="nb-days">{period === 'upcoming' ? serviceDate : daysLabel(schedule.days)}</span>}
              {!demo && <span className="nb-direction">{schedule.direction}</span>}
              {status && <p role="status">{status.serviceDate} · {status.status === 'cancelled' ? 'Cancelled' : 'Confirmed delay'} · {status.note}</p>}
              {demo && <p className="nb-endpoints">{route.stops[0]?.name ?? 'Origin unpublished'} → {route.stops.at(-1)?.name ?? 'Destination unpublished'}</p>}
              {trips.map((trip) => (
                <p key={trip.id}>
                  {fleet.buses.find((bus) => bus.busId === trip.busId)?.busCode ?? 'Bus'} · {cachedAt !== null ? 'Last reported · ' : ''}{trip.status === 'active' ? 'Trip in progress' : 'Trip ended'}
                  {trip.status === 'active' && <Link className="nb-link-btn" to={p(`/student?route=${route.id}&bus=${trip.busId}#live-panel`)}>View live map</Link>}
                </p>
              ))}
              <details>
                <summary>Stops and buses</summary>
                <div className="nb-schedule-details">
                  {!demo && <p className="nb-endpoints">{route.stops[0]?.name ?? 'Origin unpublished'} → {route.stops.at(-1)?.name ?? 'Destination unpublished'}</p>}
                  {(schedule.arrivalTime || schedule.direction) && <p>{schedule.arrivalTime ? `Expected arrival ${schedule.arrivalTime} IST` : ''} {schedule.direction ? ` · ${schedule.direction}` : ''}</p>}
                  <ol className="nb-trip-route">{route.stops.map((stop) => <li key={stop.id}>{stop.name}</li>)}</ol>
                  <Link className="nb-journey-jump" to={p(`/student/routes/${route.id}`)}>View route and boarding stops</Link>
                  <h3>Buses assigned to this route</h3>
                  {fleet.ok && assigned.length === 0 && <p>No bus is assigned.</p>}
                  <ul>
                    {assigned.map((bus) => <li key={bus.busId}>{bus.busCode} · {bus.driverName ?? 'Driver unassigned'} · {bus.capacity ?? 'Unknown'} seats</li>)}
                  </ul>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
