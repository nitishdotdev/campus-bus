import { useIsDemo } from '../../lib/rolePath';
import { useState } from 'react';
import { INCIDENT_LABELS, type IncidentType } from '@campusbus/shared';
import { AsyncStatus, PageHeader, Unsupported, whenText } from '../../components/admin/adminShared';
import { useApiData } from '../../lib/useApiData';

type WindowDays = 7 | 30 | 90;

interface Report {
  windowDays: number;
  generatedAt: string;
  fleet: {
    totalBuses: number;
    activeBuses: number;
    disabledBuses: number;
    busesWithFixInWindow: number;
    busesOnTripNow: number;
    gpsAvailabilityPct: number | null;
  };
  trips: {
    active: number;
    ended: number;
    startedInWindow: number;
    completedInWindow: number;
    averageCompletedMinutes: number | null;
    byDay: { day: string; started: number; ended: number }[];
  };
  routes: {
    routeId: number;
    routeCode: string;
    routeName: string;
    status: string;
    tripsInWindow: number;
    completedTripsInWindow: number;
    activeAssignments: number;
  }[];
  drivers: { driverId: number; fullName: string; status: string; tripsInWindow: number; lastTripStartedAt: string | null }[];
  incidents: { open: number; resolved: number; inWindow: number; byType: { type: IncidentType; count: number }[] };
  telemetry: { acceptedSamplesLast24h: number; retentionDays: number };
}

const WINDOWS: WindowDays[] = [7, 30, 90];

/** Read-only operational figures. Every number comes from the server when the page loads. */
export function ReportsPage() {
  const demo = useIsDemo();
  const [days, setDays] = useState<WindowDays>(30);
  const report = useApiData<Report>(`/api/admin/reports?days=${days}`);
  // Show a report only when it matches the selected window, so a changed window never shows old figures.
  const current = report.data && report.data.windowDays === days && !report.loading ? report.data : null;

  const maxDay = current ? Math.max(1, ...current.trips.byDay.map((d) => Math.max(d.started, d.ended))) : 1;
  const bar = (n: number) => <span className="admin-bar" aria-hidden="true" style={{ width: `${(n / maxDay) * 100}%` }} />;

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Reports"
        lead={demo ? 'Figures are calculated from this demo’s simulated activity. Days are Asia/Kolkata calendar days, today included.' : 'Figures are calculated from the database when this page loads, and nothing is estimated or stored. Days are Asia/Kolkata calendar days, today included.'}
        actions={
          <div className="admin-field">
            <label htmlFor="report-window">Time window</label>
            <select id="report-window" value={days} onChange={(e) => setDays(Number(e.target.value) as WindowDays)}>
              {WINDOWS.map((w) => (
                <option key={w} value={w}>Last {w} days</option>
              ))}
            </select>
          </div>
        }
      />

      <AsyncStatus loading={current === null && report.error === null} error={report.error} empty={false} />

      {current && (
        <>
          <p className="admin-muted">Generated {whenText(current.generatedAt)}.</p>

          <dl className="admin-stats" aria-label="Summary">
            <div className="admin-card admin-stat">
              <dt>GPS availability</dt>
              <dd className="admin-stat-value">
                {current.fleet.gpsAvailabilityPct !== null ? `${current.fleet.gpsAvailabilityPct}%` : 'No active buses'}
              </dd>
              <dd className="admin-muted">
                {current.fleet.activeBuses} enabled of {current.fleet.totalBuses} buses ({current.fleet.disabledBuses} disabled). {current.fleet.busesWithFixInWindow} had a fix in the last {current.windowDays} days.
              </dd>
            </div>
            <div className="admin-card admin-stat">
              <dt>Trips started</dt>
              <dd className="admin-stat-value">{current.trips.startedInWindow}</dd>
              <dd className="admin-muted">
                {current.trips.completedInWindow} completed · {current.trips.active} running now · {current.fleet.busesOnTripNow} buses on a trip now
              </dd>
            </div>
            <div className="admin-card admin-stat">
              <dt>Average trip length</dt>
              <dd className="admin-stat-value">
                {current.trips.averageCompletedMinutes !== null ? `${current.trips.averageCompletedMinutes} min` : 'No completed trips'}
              </dd>
              <dd className="admin-muted">Trips that ended in this window.</dd>
            </div>
            <div className="admin-card admin-stat">
              <dt>Open incidents</dt>
              <dd className="admin-stat-value">{current.incidents.open}</dd>
              <dd className="admin-muted">
                {current.incidents.inWindow} reported in this window · {current.incidents.resolved} resolved (all time)
              </dd>
            </div>
          </dl>

          <section aria-labelledby="by-day-heading">
            <h2 id="by-day-heading">Trips by day</h2>
            <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
              <table className="admin-table">
                <caption>Trips by day</caption>
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">Started</th>
                    <th scope="col">Ended</th>
                  </tr>
                </thead>
                <tbody>
                  {current.trips.byDay.map((d) => (
                    <tr key={d.day}>
                      <th scope="row">{d.day}</th>
                      <td><span className="admin-num">{d.started}</span>{bar(d.started)}</td>
                      <td><span className="admin-num">{d.ended}</span>{bar(d.ended)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="routes-report-heading">
            <h2 id="routes-report-heading">Routes</h2>
            {current.routes.length === 0 ? (
              <p className="admin-empty">No routes yet.</p>
            ) : (
              <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
                <table className="admin-table">
                  <caption>Routes</caption>
                  <thead>
                    <tr>
                      <th scope="col">Route</th>
                      <th scope="col">State</th>
                      <th scope="col">Trips started</th>
                      <th scope="col">Trips completed</th>
                      <th scope="col">Active assignments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.routes.map((r) => (
                      <tr key={r.routeId}>
                        <th scope="row">{r.routeCode} <span className="admin-muted">{r.routeName}</span></th>
                        <td><span className="admin-badge">{r.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                        <td>{r.tripsInWindow}</td>
                        <td>{r.completedTripsInWindow}</td>
                        <td>{r.activeAssignments}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="drivers-report-heading">
            <h2 id="drivers-report-heading">Drivers</h2>
            {current.drivers.length === 0 ? (
              <p className="admin-empty">No driver accounts yet.</p>
            ) : (
              <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
                <table className="admin-table">
                  <caption>Drivers</caption>
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Account</th>
                      <th scope="col">Trips started</th>
                      <th scope="col">Last trip started</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.drivers.map((d) => (
                      <tr key={d.driverId}>
                        <th scope="row">{d.fullName}</th>
                        <td><span className="admin-badge">{d.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                        <td>{d.tripsInWindow}</td>
                        <td>{d.lastTripStartedAt ? whenText(d.lastTripStartedAt) : 'No trips yet'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="incident-types-heading">
            <h2 id="incident-types-heading">Incident types</h2>
            <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
              <table className="admin-table">
                <caption>Incident types</caption>
                <thead>
                  <tr>
                    <th scope="col">Type</th>
                    <th scope="col">Reported in this window</th>
                  </tr>
                </thead>
                <tbody>
                  {current.incidents.byType.map((t) => (
                    <tr key={t.type}>
                      <th scope="row">{INCIDENT_LABELS[t.type] ?? t.type}</th>
                      <td>{t.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="admin-card" aria-labelledby="gps-data-heading">
            <h2 id="gps-data-heading">GPS data</h2>
            <p>
              {current.telemetry.acceptedSamplesLast24h} GPS samples were accepted in the last 24 hours. Raw samples are kept for{' '}
              {current.telemetry.retentionDays} days and then deleted. The 24-hour count falls inside that period, so none of those samples are deleted.
            </p>
          </section>

          <section aria-labelledby="not-available-heading">
            <h2 id="not-available-heading">Measures not yet available</h2>
            <Unsupported title="On-time performance against schedule">
              Departure times are stored, but actual departures and arrivals are not compared with them yet, so no on-time figure is shown.
            </Unsupported>
            <Unsupported title="Passenger occupancy and boardings">
              Historical boarding and occupancy reporting is not yet recorded, so no figure is shown.
            </Unsupported>
            <Unsupported title="ETA accuracy">
              Estimated arrival times are not compared with actual arrivals, so their accuracy is not measured.
            </Unsupported>
            <Unsupported title="Fuel and maintenance cost">
              No cost records exist in CampusBus. Use your fleet accounting system for these figures.
            </Unsupported>
            <Unsupported title="Driver hours and pay">
              Working hours and pay are not recorded here. Use your payroll system for these figures.
            </Unsupported>
          </section>
        </>
      )}
    </div>
  );
}
