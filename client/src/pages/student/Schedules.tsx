import { useMemo, useState } from 'react';
import { kolkataIsoWeekday, ISO_DAY_SHORT, daysLabel, type RouteDto } from '../../lib/studentData';
import { useStudent } from '../../components/student/StudentLayout';

interface Row {
  key: string;
  time: string;
  routeId: number;
  routeName: string;
  days: number[];
}

export function SchedulesPage() {
  const { routes, routesError } = useStudent();
  const [routeFilter, setRouteFilter] = useState<'all' | number>('all');
  const [dayFilter, setDayFilter] = useState<'all' | number>('all');
  const today = kolkataIsoWeekday(Date.now());

  const rows: Row[] = useMemo(() => {
    const list: RouteDto[] = routes ?? [];
    return list
      .flatMap((r) =>
        r.schedules.map((s) => ({ key: `${r.id}-${s.id}`, time: s.departureTime, routeId: r.id, routeName: r.name, days: s.days }))
      )
      .filter((row) => routeFilter === 'all' || row.routeId === routeFilter)
      .filter((row) => dayFilter === 'all' || row.days.includes(dayFilter))
      .sort((a, b) => a.time.localeCompare(b.time) || a.routeName.localeCompare(b.routeName));
  }, [routes, routeFilter, dayFilter]);

  return (
    <section className="nb-page" aria-labelledby="schedules-title">
      <h1 id="schedules-title" className="nb-page-title">Schedules</h1>
      <p className="nb-muted">Published departure times in India Standard Time (Asia/Kolkata). These are the timetable, not live trip status.</p>

      <div className="nb-toolbar">
        <label className="nb-field">
          <span>Route</span>
          <select value={routeFilter} onChange={(e) => setRouteFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">All routes</option>
            {routes?.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </label>
        <label className="nb-field">
          <span>Day</span>
          <select value={dayFilter} onChange={(e) => setDayFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">Any day</option>
            {ISO_DAY_SHORT.map((label, i) => (
              <option key={label} value={i + 1}>{label}</option>
            ))}
          </select>
        </label>
      </div>

      {routesError && <p className="nb-alert nb-alert-error" role="alert">Schedules could not load: {routesError}</p>}
      {routes === null && !routesError && <p className="nb-loading-line" role="status">Loading schedules…</p>}

      {routes !== null && rows.length === 0 && <p className="nb-empty">No scheduled departures match these filters.</p>}
      {rows.length > 0 && (
        <div className="nb-table-wrap">
          <table className="nb-table">
            <caption className="sr-only">Scheduled departures</caption>
            <thead>
              <tr>
                <th scope="col">Departs (IST)</th>
                <th scope="col">Route</th>
                <th scope="col">Runs</th>
                <th scope="col">Today</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td><strong>{row.time}</strong></td>
                  <td>{row.routeName}</td>
                  <td>{daysLabel(row.days)}</td>
                  <td>{row.days.includes(today) ? <span className="nb-tag nb-tag-green">Runs today</span> : <span className="nb-muted">Not today</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
