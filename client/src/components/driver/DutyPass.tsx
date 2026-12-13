import { useIsDemo, usePath } from '../../lib/rolePath';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime, type TrackingStatus } from '@campusbus/shared';
import { kolkataIsoWeekday, nextDeparture } from '../../lib/studentData';
import { useDriver } from './DriverLayout';
import { StatusBadge } from '../StatusBadge';
import { TripBadge } from './DriverParts';

/** Destination board on the left, punched timetable stub on the right. */
export function DutyPass({ busName, status, cursor, nextStop, eta }: {
  busName: string | undefined; status: TrackingStatus; cursor: number | null; nextStop: string; eta: string;
}) {
  const p = usePath();
  const demo = useIsDemo();
  const { data, trip } = useDriver();
  const a = data?.assignment;
  const route = data?.route;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const planned = useMemo(() => route && nextDeparture([route], now), [route, now]);
  const today = useMemo(() => kolkataIsoWeekday(now), [now]);
  if (!a || !data) return null;
  const total = route?.stops.length ?? 0;
  const reached = Math.min(total, cursor ?? 0);
  const day = planned && (planned.offset === 0 ? 'Today' : planned.offset === 1 ? 'Tomorrow'
    : new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
      .format(now + planned.offset * 86_400_000));

  return (
    <section className={`nb-panel nb-ops-hero duty-pass${trip ? ' is-running' : ''}`} aria-labelledby="assignment-heading">
      <header className="duty-pass-head">
        <div>
          <div className="duty-pass-tags">
            <span>{a.routeCode}</span>
            <TripBadge live={Boolean(trip)} label={trip ? 'TRIP IN PROGRESS' : 'NO ACTIVE TRIP'} />
          </div>
          <h2 id="assignment-heading"><Link aria-label={`Open My Bus · ${a.busCode}`} to={p('/driver/bus')}>{busName ?? a.busCode}</Link></h2>
          <strong>{a.routeName}</strong>
        </div>
        <Coach />
      </header>
      {(!demo || trip) && <dl className={trip ? 'nb-ops-facts nb-ops-facts-active' : 'nb-ops-facts'} aria-label={trip ? 'Next stop and arrival' : 'Assignment details'}>
        <div>
          <dt>{trip ? 'Next stop' : 'Next planned departure'}</dt>
          <dd>{trip ? nextStop : planned ? <Link to={p('/driver/trips')}>{planned.schedule.departureTime} <small>{day} · IST</small></Link>
            : <Link to={p('/driver/trips')}>View timetable</Link>}</dd>
        </div>
        {trip ? <div><dt>ETA</dt><dd>{eta}</dd></div>
          : <div><dt>Today&apos;s Trips</dt><dd>{route?.schedules.filter(s => s.days.includes(today)).length ?? '—'}</dd></div>}
      </dl>}
      {!demo && <div className="duty-pass-footer">
        {trip ? <>
          <p className="nb-trip-since">Trip active since {formatKolkataTime(trip.startedAt)}
            {trip.source === 'simulated' ? ' · SIMULATED GPS (development)' : ''}</p>
          <StatusBadge status={status} />
        </> : <>
          <Link to={p('/driver/bus')}>{a.acknowledgedAt ? 'Assignment confirmed' : 'Review assignment'}</Link>
          <span>{data.bus ? `${data.bus.capacity} seats` : 'Capacity unknown'}</span>
        </>}
      </div>}
      {!demo && total > 0 && <div className="duty-route">
        <span>{trip ? `${reached} / ${total} reached` : route?.stops[0]?.name}</span>
        {trip ? <progress aria-label="Stops reached" max={total} value={reached} /> : <b>{total} stops</b>}
        <span>{route?.stops[total - 1]?.name}</span>
      </div>}
    </section>
  );
}

/** Original screen-printed coach sticker. */
function Coach() {
  return <svg viewBox="0 0 158 128" aria-hidden="true" focusable="false">
    <g stroke="#14130f" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
      <path fill="#fffdf5" d="m80 4 15 17 25-7 2 26 24 7-14 20 14 22-27 4-6 26-22-11-18 16-14-19-26 7-2-24-23-9 15-19L9 37l26-1 6-22 22 8Z"/>
      <g transform="rotate(-8 79 67)">
        <rect x="48" y="89" width="13" height="22" rx="4"/>
        <rect x="98" y="89" width="13" height="22" rx="4"/>
        <path fill="#ffbd38" d="M43 98V42q0-16 16-16h40q16 0 16 16v56Z"/>
        <rect x="49" y="44" width="60" height="31" rx="5" fill="#90dfff"/>
        <path d="M58 66l12-14m-1 14 9-10" stroke="white"/>
        <path d="M80 44v31m-37-23H31v14m84-14h12v14M66 35h26M72 85h15"/>
        <path fill="#ff827e" d="M41 93h76v8H41Z"/>
        <circle cx="56" cy="85" r="5" fill="white"/><circle cx="102" cy="85" r="5" fill="white"/>
      </g>
      <path d="M139 20l6-8m-3 17 11-2M18 95l-9 6m17 0-4 11" />
    </g>
  </svg>;
}
