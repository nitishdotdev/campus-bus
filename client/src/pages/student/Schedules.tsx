import { ServiceNotices, useServiceNotices } from '../../components/ServiceNotices';
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { daysLabel, ISO_DAY_SHORT, kolkataIsoWeekday, useAccessibleFleet } from '../../lib/studentData';
import { useApiData } from '../../lib/useApiData';
import { useStudent } from '../../components/student/StudentLayout';
import { usePath } from '../../lib/rolePath';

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
  const filterId = useId();
  const p = usePath();
  const { routes, routesError, savedRoutes, savedRoutesError } = useStudent();
  const fleet = useAccessibleFleet(routes);
  const linked = useApiData<{ trips: LinkedTrip[] }>('/api/scheduled-trips');
  useEffect(() => {
    const poll = setInterval(linked.reload, 15_000);
    return () => clearInterval(poll);
  }, [linked.reload]);
  const [period, setPeriod] = useState('weekly');
  const [query, setQuery] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  const [busFilter, setBusFilter] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const notices = useServiceNotices();
  const [stopFilter, setStopFilter] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const now = Date.now();
  const today = kolkataIsoWeekday(now);
  const clock = serviceTime(now);
  const dateWeekday = dateFilter ? kolkataIsoWeekday(Date.parse(`${dateFilter}T12:00:00+05:30`)) : null;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }), []);
  const todayDate = dateFormat.format(now);
  const selectedDay = dayFilter ? Number(dayFilter) : null;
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
        if (selectedDay !== null && (!schedule.days.includes(selectedDay) || (dateWeekday !== null && dateWeekday !== selectedDay))) return [];
        if (period === 'today' && ((dateFilter && dateFilter !== todayDate) || (selectedDay !== null && selectedDay !== today))) return [];
        if (period === 'today' && !schedule.days.includes(today)) return [];
        const offset = Array.from({ length: 8 }, (_, day) => day).find((day) => {
          const weekday = (today - 1 + day) % 7 + 1;
          if (selectedDay !== null && weekday !== selectedDay) return false;
          const serviceDay = dateFormat.format(now + day * 86_400_000);
          if (dateFilter && dateFilter !== serviceDay) return false;
          return schedule.days.includes(weekday) && (day > 0 || schedule.departureTime >= clock)
            && !notices.data?.notices.some((notice) => notice.status === 'cancelled' && notice.scheduleId === schedule.id && notice.serviceDate === serviceDay);
        }) ?? 8;
        return [{ route, schedule, assigned, offset }];
      });
    }).sort((a, b) => (period === 'upcoming' ? a.offset - b.offset : 0)
      || a.schedule.departureTime.localeCompare(b.schedule.departureTime)
      || a.route.name.localeCompare(b.route.name));
  }, [routeList, query, routeFilter, busFilter, selectedDay, dateFilter, todayDate, stopFilter, savedOnly, savedRoutes, fleet.buses, period, today, clock, now, dateWeekday, dateFormat, notices.data]);
  const next = rows.filter((row) => row.offset < 8).filter((row) => period !== 'today' || row.offset === 0).reduce<typeof rows[number] | undefined>(
    (best, row) => !best || row.offset < best.offset ||
      (row.offset === best.offset && row.schedule.departureTime < best.schedule.departureTime) ? row : best, undefined
  );
  const stops = [...new Set(routeList.flatMap((route) => route.stops.map((stop) => stop.name)))].sort();

  return (
    <section className="nb-page" aria-labelledby="schedules-title">
      <h1 id="schedules-title" className="nb-page-title">Schedules</h1>
      <p className="nb-muted">Published departures in India Standard Time. Trip status appears only when a driver links a real trip to that departure.</p>
      {next && <p className="nb-tag">Next published departure · {next.route.name} · {next.offset === 0 ? 'Today' : ISO_DAY_SHORT[(today - 1 + next.offset) % 7]} at {next.schedule.departureTime}</p>}
      <ServiceNotices routeId={routeFilter ? Number(routeFilter) : undefined} />
      <div className="nb-toolbar nb-toolbar-filters" role="search" aria-label="Filter schedules">
        <div className="nb-field"><label htmlFor={`${filterId}-view`}>View</label><select id={`${filterId}-view`} value={period} onChange={(e) => setPeriod(e.target.value)}>
          <option value="weekly">Weekly schedules</option><option value="today">Today</option><option value="upcoming">Upcoming departures</option>
        </select></div>
        <label className="nb-field"><span>Search</span><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <div className="nb-field"><label htmlFor={`${filterId}-route`}>Route</label><select id={`${filterId}-route`} value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
          <option value="">All routes</option>{routeList.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}
        </select></div>
        <div className="nb-field"><label htmlFor={`${filterId}-bus`}>Bus</label><select id={`${filterId}-bus`} value={busFilter} onChange={(e) => setBusFilter(e.target.value)}>
          <option value="">All buses</option>{fleet.buses.map((bus) => <option key={bus.busId} value={bus.busId}>{bus.busCode}</option>)}
        </select></div>
        <label className="nb-field"><span>Service date</span><input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} /></label>
        <div className="nb-field"><label htmlFor={`${filterId}-day`}>Day</label><select id={`${filterId}-day`} value={dayFilter} onChange={(e) => setDayFilter(e.target.value)}>
          <option value="">Any day</option>{ISO_DAY_SHORT.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}
        </select></div>
        <div className="nb-field"><label htmlFor={`${filterId}-stop`}>Boarding stop</label><select id={`${filterId}-stop`} value={stopFilter} onChange={(e) => setStopFilter(e.target.value)}>
          <option value="">Any stop</option>{stops.map((stop) => <option key={stop}>{stop}</option>)}
        </select></div>
        <label className="nb-check"><input type="checkbox" checked={savedOnly} disabled={!savedRoutes} onChange={(e) => setSavedOnly(e.target.checked)} /> <span>Saved routes only</span></label>
      </div>
      {savedRoutesError && <p className="nb-alert nb-alert-warn" role="status">Saved routes filter is unavailable: {savedRoutesError}</p>}
      {routesError && <p className="nb-alert nb-alert-error" role="alert">Schedules could not load: {routesError}</p>}
      {linked.error && <p className="nb-alert nb-alert-warn" role="status">Linked trip status is unavailable.</p>}
      {routes === null && !routesError && <p className="nb-loading-line" role="status">Loading schedules…</p>}
      {routes !== null && rows.length === 0 && <p className="nb-empty">No scheduled departures match these filters.</p>}
      <ul className="nb-card-grid nb-schedule-grid">
        {rows.map(({ route, schedule, assigned }) => {
          const trips = linked.data?.trips.filter((trip) => trip.scheduleId === schedule.id && (!dateFilter || trip.serviceDate === dateFilter)) ?? [];
          const status = notices.data?.notices.find((notice) => notice.scheduleId === schedule.id && notice.serviceDate === (dateFilter || todayDate));
          return (
            <li key={schedule.id} className="nb-card nb-schedule-card">
              <h2 className="nb-card-title">{route.name}</h2>
              <p className="nb-schedule-time"><strong>{schedule.departureTime} IST</strong> · {daysLabel(schedule.days)}</p>
              {status && <p role="status">{status.status === 'cancelled' ? 'Cancelled' : 'Confirmed delay'} · {status.note}</p>}
              <p>{route.stops[0]?.name ?? 'Origin unpublished'} → {route.stops.at(-1)?.name ?? 'Destination unpublished'}</p>
              <details>
                <summary>Stops and buses</summary>
                <div className="nb-schedule-details">
                  {(schedule.arrivalTime || schedule.direction) && <p>{schedule.arrivalTime ? `Expected arrival ${schedule.arrivalTime} IST` : ''} {schedule.direction ? ` · ${schedule.direction}` : ''}</p>}
                  <ol className="nb-trip-route">{route.stops.map((stop) => <li key={stop.id}>{stop.name}</li>)}</ol>
                  <h3>Buses assigned to this route</h3>
                  {assigned.length === 0 && <p>No bus is assigned.</p>}
                  <ul>
                    {assigned.map((bus) => <li key={bus.busId}>{bus.busCode} · {bus.driverName ?? 'Driver unassigned'} · {bus.capacity ?? 'Unknown'} seats</li>)}
                  </ul>
                  {trips.map((trip) => (
                    <p key={trip.id}>
                      {fleet.buses.find((bus) => bus.busId === trip.busId)?.busCode ?? 'Bus'} · {trip.status === 'active' ? 'Trip in progress' : 'Trip ended'}
                      {trip.status === 'active' && <Link className="nb-link-btn" to={p(`/student?route=${route.id}&bus=${trip.busId}#live-panel`)}>View live map</Link>}
                    </p>
                  ))}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
