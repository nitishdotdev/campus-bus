import { useEffect, useState } from 'react';
import { demoBusName } from '../../demo/fixtures';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { Link } from 'react-router-dom';
import { formatKolkataTime } from '@campusbus/shared';
import { kolkataIsoWeekday } from '../../lib/studentData';
import { useDriver } from '../../components/driver/DriverLayout';
import { PanelHead, TripBadge } from '../../components/driver/DriverParts';
import { Icon } from '../../components/student/Icons';

const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * My Trips: the active trip, today's timetable and the next seven days. Timetable rows come
 * from published schedules, so they show planned departures, not trips that actually ran.
 */
export function DriverTripsPage() {
  const p = usePath();
  const demo = useIsDemo();
  const d = useDriver();
  const a = d.data?.assignment ?? null;
  const route = d.data?.route ?? null;
  const busName = demo && a ? demoBusName(a.busId, a.busCode) : undefined;
  const [today, setToday] = useState(() => kolkataIsoWeekday(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setToday(kolkataIsoWeekday(Date.now())), 30_000);
    return () => clearInterval(timer);
  }, []);

  const upcoming = route
    ? Array.from({ length: 7 }, (_, offset) => {
        const weekday = ((today - 1 + offset) % 7) + 1;
        const rows = route.schedules.filter((s) => s.days.includes(weekday)).map((s) => s.departureTime).sort();
        return { offset, weekday, times: rows };
      }).filter((day) => day.times.length > 0)
    : [];

  // The dashboard already supports both published and unscheduled starts.
  const chooseDeparture = !demo && upcoming[0]?.offset === 0;

  return (
    <section className="nb-page" aria-labelledby="trips-title">
      <div className="nb-page-head">
        <div>
          <h1 id="trips-title" className="nb-page-title">My Trips</h1>
        </div>
        <Link className="nb-btn" to={p('/driver/history')}>Open Trip History</Link>
      </div>

      {d.data === null && !d.loadError && <p className="nb-loading-line" role="status">Loading your trips…</p>}
      {d.loadError && <p className="nb-alert nb-alert-error" role="alert">Trips could not load: {d.loadError}</p>}
      {d.data !== null && !a && <p className="nb-empty">You have no bus assigned, so there are no trips to show.</p>}

      {a && route && (
        <>
          <section className="nb-panel" aria-labelledby="active-heading">
            <PanelHead
              tone="green"
              icon="bus"
              title="Active trip"
              id="active-heading"
              right={<TripBadge live={Boolean(d.trip)} label={d.trip ? 'IN PROGRESS' : 'NOT STARTED'} />}
            />
            <div className="nb-panel-body">
              <strong>{a.routeName}</strong>
              <p>{busName ? `${busName} · ` : ''}{a.busCode}{d.trip && ` · Started ${formatKolkataTime(d.trip.startedAt)} IST`}</p>
              <div className="nb-inline-actions">
                {d.trip ? (
                  <Link className="nb-btn" to={p('/driver')}>View trip controls</Link>
                ) : chooseDeparture ? (
                  <Link className="nb-btn nb-btn-go" to={p('/driver')}>Choose departure or start unscheduled</Link>
                ) : (
                  <button type="button" className="nb-btn nb-btn-go" disabled={d.busy || !d.telemetry.online || Boolean(d.loadError)} onClick={() => void d.startTrip(demo ? 'simulated' : 'production')}>
                    <Icon name="play" size={18} /> {demo ? 'Start simulated trip' : 'Start Trip'}
                  </button>
                )}
                {!demo && <p>Use trip controls only while parked.</p>}
              </div>
            </div>
          </section>

          <section className="nb-panel" aria-labelledby="timetable-heading">
            <PanelHead tone="sky" icon="calendar" title="Planned departures, next 7 days" id="timetable-heading" />
            <div className="nb-panel-body">
              <p className="nb-fineprint">Published timetable · All times in IST</p>
              {upcoming.length === 0 && <p className="nb-empty">No departures are scheduled on {route.name} in the next seven days.</p>}
              <ul className="nb-day-list">
                {upcoming.map((day) => (
                  <li key={day.offset}>
                    <h3>
                      {DAY_LONG[day.weekday - 1]}
                      {day.offset === 0 && <span className="nb-tag nb-tag-yellow">Today</span>}
                    </h3>
                    <p>{day.times.join(' · ')}</p>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
