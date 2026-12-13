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
  const today = kolkataIsoWeekday(Date.now());

  const upcoming = route
    ? Array.from({ length: 7 }, (_, offset) => {
        const weekday = ((today - 1 + offset) % 7) + 1;
        const rows = route.schedules.filter((s) => s.days.includes(weekday)).map((s) => s.departureTime);
        return { offset, weekday, times: rows };
      }).filter((day) => day.times.length > 0)
    : [];

  return (
    <section className="nb-page" aria-labelledby="trips-title">
      <div className="nb-page-head">
        <div>
          <h1 id="trips-title" className="nb-page-title">My Trips</h1>
          <p className="nb-muted">Your assigned route and planned departures, in Asia/Kolkata time.</p>
        </div>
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
              right={<TripBadge live={Boolean(d.trip)} label={d.trip ? 'IN PROGRESS' : 'NONE'} />}
            />
            <div className="nb-panel-body">
              {d.trip ? (
                <p>
                  {a.routeName} on {a.busCode}, started {formatKolkataTime(d.trip.startedAt)}.{' '}
                  <Link to={p('/driver')}>Open the dashboard to end or update it.</Link>
                </p>
              ) : (
                <div className="nb-inline-actions">
                  <p>No trip is active. Start one when the bus is ready to leave.</p>
                  <button type="button" className="nb-btn nb-btn-go" disabled={d.busy} onClick={() => void d.startTrip(demo ? 'simulated' : 'production')}>
                    <Icon name="play" size={18} /> {demo ? 'Start simulated trip' : 'Start Trip'}
                  </button>
                </div>
              )}
            </div>
          </section>

          <section className="nb-panel" aria-labelledby="timetable-heading">
            <PanelHead tone="sky" icon="calendar" title="Planned departures, next 7 days" id="timetable-heading" />
            <div className="nb-panel-body">
              <p className="nb-fineprint">Planned times from the published timetable. They do not show trips that ran.</p>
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

      <section className="nb-panel" aria-labelledby="trip-details-heading">
        <PanelHead tone="pink" icon="clock" title="Trip details and history" id="trip-details-heading" />
        <div className="nb-panel-body">
          <p>Completed and cancelled trips, with start and end times, are listed in Trip History.</p>
          <Link className="nb-btn" to={p('/driver/history')}>Open Trip History</Link>
        </div>
      </section>

    </section>
  );
}
