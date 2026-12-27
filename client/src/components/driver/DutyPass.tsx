import { Icon } from '../student/Icons';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime, type TrackingStatus } from '@campusbus/shared';
import { kolkataIsoWeekday, nextDeparture } from '../../lib/studentData';
import { useDriver } from './DriverLayout';
import { StatusBadge } from '../StatusBadge';
import { TripBadge } from './DriverParts';

/** Assignment and route progress. */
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
          <h2 id="assignment-heading"><Link aria-label={`Open My Bus · ${a.busCode}`} to={p('/driver/bus')}><Icon name="bus" size={28} />{busName ?? a.busCode}</Link></h2>
          <strong>{a.routeName}</strong>
        </div>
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
          <Link to={p('/driver/bus')}>{a.acknowledgedAt ? 'Assignment confirmed' : 'Review & accept assignment'}</Link>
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
