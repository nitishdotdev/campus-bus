import { useIsDemo, usePath } from '../../lib/rolePath';
import { demoBusName } from '../../demo/fixtures';
import { Pager } from '../../components/Pager';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime, type BusLive } from '@campusbus/shared';
import { AdminIcon } from '../../components/admin/AdminIcons';
import { useAdminLive } from '../../components/admin/adminContext';
import { etaText, whenText } from '../../components/admin/adminShared';
import { StatusBadge } from '../../components/StatusBadge';
import { useServiceNotices } from '../../components/ServiceNotices';
import { kolkataIsoWeekday, type RouteDto } from '../../lib/studentData';

function ageOf(bus: BusLive, now: number) {
  if (!bus.position) return 'No fix';
  const oldest = Math.min(Date.parse(bus.position.receivedAt), Date.parse(bus.position.recordedAt));
  const age = Math.max(0, Math.floor((now - oldest) / 1000));
  if (age < 60) return `${age}s ago`;
  if (age < 3600) return `${Math.floor(age / 60)}m ago`;
  return whenText(bus.position.recordedAt);
}

function RunSheet({ bus, route, close }: { bus: BusLive; route: RouteDto | undefined; close: () => void }) {
  const path = usePath();
  const { statusOf, nowMs } = useAdminLive();
  const forecasts = new Map(bus.forecast?.stops.map(stop => [stop.position, stop]));
  const position = bus.position;
  const status = statusOf(bus);
  const speed = status === 'LIVE' && position?.speedMps != null ? Math.round(position.speedMps * 3.6) : null;
  const active = bus.tripActive;
  const routeIsCurrent = route && (!active || (route.stops.length === bus.stopCount &&
    (bus.completed || route.stops[bus.nextStopIndex]?.name === bus.nextStopName)));
  return (
    <section className="dispatch-sheet" tabIndex={0} aria-label={`Stop progress for ${bus.busCode}`}>
      <header>
        <h3>{bus.busCode}</h3>
        <button type="button" aria-label="Clear selected bus" onClick={close}><AdminIcon name="close" /></button>
      </header>
      <div className="dispatch-facts">
        {bus.tripActive && <b>{bus.completed ? 'All stops passed' : `Next · ${bus.nextStopName ?? 'Unknown stop'}`}</b>}
        <strong>{bus.routeCode ?? 'No route'} · {bus.driverName ?? 'No driver'}</strong>
        {bus.tripActive && !bus.completed && <span>ETA · {etaText(bus.etaToNextStopS, bus.etaUncertaintyS, bus.forecast?.confidence)}</span>}
        {bus.source === 'simulated' && <b>Simulated trip</b>}
        <div><StatusBadge status={status} /> {ageOf(bus, nowMs)}</div>
        {position && <span>±{Math.round(position.accuracyM)} m · {speed === null ? 'Speed unavailable' : `${speed} km/h`}</span>}
        <Link to={path(`/admin/buses?bus=${bus.busId}`)}>Bus details <AdminIcon name="arrow" size={15} /></Link>
      </div>
      {active && bus.stopCount > 0 && <>
        <label>{bus.completed ? 'Route complete' : `${bus.nextStopIndex} of ${bus.stopCount} stops passed`}
          <progress value={bus.nextStopIndex} max={bus.stopCount} />
        </label>
        {bus.forecast && <small>Estimates as of {whenText(bus.forecast.generatedAt)} IST · schematic distances</small>}
      </>}
      {route && routeIsCurrent && route.stops.length > 0 ? (
        <ol className="dispatch-line">
          {route.stops.map(stop => {
            const passed = active && stop.position < bus.nextStopIndex;
            const next = active && !bus.completed && stop.position === bus.nextStopIndex;
            const estimate = active && !passed && !bus.completed ? forecasts.get(stop.position) : undefined;
            return <li key={stop.id} aria-current={next ? 'step' : undefined} className={passed ? 'served' : undefined}>
              <span>{passed ? <AdminIcon name="check" size={16} /> : stop.position + 1}</span>
              <div>
                <strong>{next && 'Next · '}{stop.name}</strong>
                {passed && <small>Passed</small>}
                {estimate ? <small>
                  <time dateTime={estimate.arrivalAt}>{formatKolkataTime(estimate.arrivalAt)}</time> · {estimate.remainingM < 1000 ? `${Math.round(estimate.remainingM)} m` : `${(estimate.remainingM / 1000).toFixed(1)} km`}
                  <br />{etaText(estimate.etaS, estimate.uncertaintyS, estimate.confidence)}
                </small> : active && !passed && <small>ETA unavailable</small>}
              </div>
            </li>;
          })}
        </ol>
      ) : <small>{bus.routeId ? 'Stop list unavailable.' : 'No route assigned.'}</small>}
    </section>
  );
}

export function FleetRail({ buses, selected, route, select }: {
  buses: BusLive[]; selected: BusLive | undefined; route: RouteDto | undefined; select: (id: number | null) => void;
}) {
  const { statusOf, nowMs, loaded } = useAdminLive();
  const demo = useIsDemo();
  const path = usePath();
  const placed = buses.filter(bus => bus.position);
  const waiting = buses.filter(bus => !bus.position);
  return <div className="dispatch-rail">
    {selected && <RunSheet key={selected.busId} bus={selected} route={route} close={() => select(null)} />}
    {loaded && buses.length > 0 && (
      <div className="dispatch-roster">
        {placed.length > 0 && <>
          <h3>On map <span>{placed.length}</span></h3>
          <table aria-label="Buses with a reported position">
            <tbody>{placed.map(bus => <tr key={bus.busId} aria-selected={selected?.busId === bus.busId}>
              <th scope="row">
                <button type="button" aria-pressed={selected?.busId === bus.busId} onClick={() => select(bus.busId)}>
                  <span className="sr-only">Select bus </span>
                  {demo && demoBusName(bus.busId, bus.busCode) || bus.busCode} <small>{bus.routeCode ?? 'No route'}</small>
                </button>
              </th>
              <td>
                <StatusBadge status={statusOf(bus)} />
                <small title={whenText(bus.position?.recordedAt)}>{ageOf(bus, nowMs)} · ±{Math.round(bus.position!.accuracyM)} m</small>
              </td>
            </tr>)}</tbody>
          </table>
        </>}
        {waiting.length > 0 && <>
          <h3>Without GPS <span>{waiting.length}</span></h3>
          {waiting.map(bus => <div key={bus.busId} className="dispatch-waiting">
            <Link to={path(`/admin/buses?bus=${bus.busId}`)}>{demo && demoBusName(bus.busId, bus.busCode)} {bus.busCode}</Link>
            <button type="button"
            aria-pressed={selected?.busId === bus.busId} onClick={() => select(bus.busId)}>
            <span className="sr-only">Inspect bus {bus.busCode}: </span>
            <strong>{bus.routeCode ?? 'No route'}</strong>{' '}
            <small>{bus.busStatus === 'disabled' ? 'Disabled' : bus.tripActive ? 'Awaiting GPS' : 'No active trip'} · {bus.driverName ?? 'No driver'}</small>
          </button></div>)}
        </>}
      </div>
    )}
  </div>;
}

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

/** Published service only. A scheduled departure never implies a trip has started. */
export function DepartureBoard({ routes }: { routes: RouteDto[] }) {
  const path = usePath();
  const { nowMs } = useAdminLive();
  const service = useServiceNotices();
  const demo = useIsDemo();
  const [scope, setScope] = useState('upcoming');
  const [offset, setOffset] = useState(0);
  const minute = Math.floor(nowMs / 60_000);
  const departures = useMemo(() => {
    const now = minute * 60_000;
    const date = day.format(now);
    const today = kolkataIsoWeekday(now);
    const time = clock.format(now);
    const notices = new Map(service.data?.notices.filter(n => n.serviceDate === date).map(n => [n.scheduleId, n]));
    return routes.flatMap(route => route.status !== 'active' ? [] : route.schedules
      .filter(s => s.days.includes(today) &&
        (scope === 'today' || (scope === 'changes' ? notices.has(s.id) : s.departureTime >= time)))
      .map(schedule => ({ route, schedule, change: notices.get(schedule.id) })))
      .sort((a, b) => a.schedule.departureTime.localeCompare(b.schedule.departureTime));
  }, [routes, service.data, minute, scope]);
  const limit = 5;
  const start = Math.min(offset, Math.max(0, Math.floor((departures.length - 1) / limit) * limit));
  return <section className="admin-panel dispatch-board" aria-label="Published departures">
    <header className="admin-panel-head tone-blue-head">
      <h2>Today’s timetable · IST</h2>
      <Link className="admin-view-all" to={path('/admin/routes')}>Routes <AdminIcon name="arrow" size={16} /></Link>
    </header>
    {!demo && <nav aria-label="Departure schedule" className="dispatch-schedule">
      <select aria-label="Show departures" value={scope} onChange={event => {
        setScope(event.target.value);
        setOffset(0);
      }}>
        <option value="upcoming">Upcoming</option>
        <option value="today">All today</option>
        <option value="changes">Delays &amp; cancellations</option>
      </select>
      <Link to={path('/admin/routes#timetable')}>Edit timetable</Link>
    </nav>}
    {service.error && <p role="status">Service changes could not refresh.{!demo && <>
      {service.data && ' Displaying the last known notices.'} <button type="button" className="admin-btn" onClick={service.reload}>Retry</button>
    </>}</p>}
    {!demo && !service.error && !service.data && <p role="status">Checking service changes…</p>}
    {!departures.length && (scope !== 'changes' || (service.data && !service.error)) && <p>{
      scope === 'changes' ? 'No delays or cancellations published today.' :
        scope === 'today' ? 'No published departures today.' : 'No more published departures today.'
    }</p>}
    {departures.slice(start, start + limit).map(({ route, schedule, change }) => <div key={schedule.id}>
      <time>{schedule.departureTime}</time>
      <span><strong>{route.code}</strong> · {schedule.direction || route.name}
        {change && <small>{change.status === 'cancelled' ? 'Cancelled' : 'Delayed'} · {change.note}</small>}
      </span>
    </div>)}
    {!demo && <Pager label="Departures" total={departures.length} offset={start} limit={limit} onChange={setOffset} />}
  </section>;
}
