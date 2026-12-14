import { useEffect, useState } from 'react';
import { DISPLAY_TIME_ZONE, formatKolkataDateTime } from '@campusbus/shared';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { getFounderAnalytics, presetRange, todayInKolkata, validateAnalyticsRange, type AnalyticsPreset, type AnalyticsRange, type FounderAnalytics } from '../../lib/founderAnalytics';
import { usePlatformAuth } from '../../lib/platformAuth';
import { FounderReport } from './FounderReport';
import { PlatformSearch } from './PlatformSearch';
import { AnalyticsExclusions } from './AnalyticsExclusions';
import './analytics.css';

const number = new Intl.NumberFormat('en-IN');
const views = [
  { name: 'Vercel', gaps: 'Acquisition channels, devices and Core Web Vitals', href: 'https://vercel.com/dashboard' },
  { name: 'PostHog', gaps: 'Conversion, activation and retention', href: 'https://app.posthog.com/' }
];

type Query = { range: AnalyticsRange; revision: number };
type Result =
  | { query: Query; state: 'ready'; data: FounderAnalytics }
  | { query: Query; state: 'error'; message: string };

export function PlatformAnalytics() {
  const { reportError } = usePlatformAuth();
  const [preset, setPreset] = useState<AnalyticsPreset>('7');
  const [query, setQuery] = useState<Query>(() => ({ range: presetRange('7'), revision: 0 }));
  const [custom, setCustom] = useState<AnalyticsRange>(query.range);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [response, setResponse] = useState<Result | null>(null);
  const current = response?.query === query ? response : null;

  useEffect(() => {
    const controller = new AbortController();
    // StrictMode replays setup/cleanup on mount; dispatch only after that synchronous cleanup.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void getFounderAnalytics(query.range, controller.signal).then((data) => {
        if (!controller.signal.aborted) setResponse({ query, state: 'ready', data });
      }).catch((err: unknown) => {
        if (controller.signal.aborted || reportError(err)) return;
        setResponse({ query, state: 'error', message: err instanceof ApiError && err.code === 'NETWORK'
          ? 'Could not reach CampusBus. Check your connection and retry.'
          : 'Analytics could not be loaded. Retry in a moment.' });
      });
    });
    return () => controller.abort();
  }, [query, reportError]);

  function request(range: AnalyticsRange) {
    setQuery((previous) => ({ range, revision: previous.revision + 1 }));
  }

  return (
    <section className="sa-analytics" aria-labelledby="sa-analytics-title">
      <header className="sa-analytics-intro">
        <div>
          <p className="sa-analytics-kicker">Founder intelligence</p>
          <h1 id="sa-analytics-title">Analytics</h1>
          <p>Platform-wide account and transport activity. Reporting days use {DISPLAY_TIME_ZONE}.</p>
        </div>
        <button className="btn" type="button" onClick={() => request(query.range)} disabled={!current}>Refresh</button>
      </header>
      <form className="sa-analytics-controls" onSubmit={(event) => {
        event.preventDefault();
        const problem = validateAnalyticsRange(custom);
        setInvalid(problem);
        if (!problem) request(custom);
      }}>
        <label className="field">
          Date range
          <select value={preset} onChange={(event) => {
            const next = event.currentTarget.value as AnalyticsPreset;
            setPreset(next);
            setInvalid(null);
            if (next === 'custom') setCustom(query.range);
            else request(presetRange(next));
          }}>
            <option value="today">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="custom">Custom date range</option>
          </select>
        </label>
        {preset === 'custom' && <>
          <label className="field">Start date
            <input type="date" min="2000-01-01" required value={custom.start} max={todayInKolkata()} onChange={(event) => {
              setCustom({ ...custom, start: event.currentTarget.value });
              setInvalid(null);
            }} />
          </label>
          <label className="field">End date
            <input type="date" min="2000-01-01" required value={custom.end} max={todayInKolkata()} onChange={(event) => {
              setCustom({ ...custom, end: event.currentTarget.value });
              setInvalid(null);
            }} />
          </label>
          <button className="btn" type="submit">Apply dates</button>
        </>}
      </form>
      {invalid && <p role="alert" className="alert alert-error">{invalid}</p>}
      {!current && <p role="status" className="page-loading">Loading CampusBus analytics…</p>}
      {current?.state === 'error' && <div className="alert alert-error" role="alert">
        {current.message} <button className="btn" type="button" onClick={() => request(query.range)}>Retry analytics</button>
      </div>}
      {current?.state === 'ready' && <NativeMetrics data={current.data} />}
      <PlatformSearch range={query.range} revision={query.revision} />
      <AnalyticsExclusions onChanged={() => request(query.range)} />
      <section aria-labelledby="sa-analytics-providers" className="card sa-analytics-providers">
        <h2 id="sa-analytics-providers" className="card-title">Growth and search</h2>
        <p>Not reported in this dashboard. Open each provider to see the data and configuration it has available.</p>
        <ul className="sa-list">
          {views.map(({ name, gaps, href }) => <li key={name}><a href={href}>{name}</a><span>{gaps}</span></li>)}
        </ul>
        <p>Platform status and release information: <Link to="?view=system-health">System health</Link>.</p>
      </section>
    </section>
  );
}

function NativeMetrics({ data }: { data: FounderAnalytics }) {
  const { range, users, colleges, buses, trips, daily, coverage, engagement } = data;
  const windowTiles: [string, number, string][] = [
    ['Accounts created', users.registrations, 'Includes staff provisioning; not just self-service signup.'],
    ['Colleges with trip activity', colleges.operationallyActive, 'Enabled colleges with a qualifying production trip started in this range.'],
    ['Trips started', trips.started, 'Qualifying trip starts in the selected dates.'],
    ['Trips completed', trips.completed, 'Qualifying completions in the selected dates; not a share of starts.']
  ];
  const currentTiles: [string, number, string][] = [
    ['Registered accounts', users.total, `${number.format(users.activeAccounts)} with active account status; not engagement.`],
    ['Registered colleges', colleges.total, `${number.format(colleges.activeStatus)} enabled; not necessarily operating.`],
    ['Registered buses', buses.total, `${number.format(buses.inService)} enabled in fleet inventory.`],
    ['Active trips', trips.active, `${number.format(buses.running)} buses assigned to running trips.`]
  ];

  return <>
    <p role="status" className="sa-analytics-source">
      <strong>Source: CampusBus database.</strong> Updated {formatKolkataDateTime(data.asOf)} IST.
    </p>
    {!coverage.accountExclusionsConfigured && <p className="alert">
      Test-account exclusions are not configured. Account and inventory figures may include operational test fixtures.
    </p>}
    <MetricGroup heading={`Selected period · ${range.start} to ${range.end}`} values={windowTiles} />
    {users.studentEnrollmentPaths && <MetricGroup heading="Student registrations by enrollment path" values={[
      ['Public college directory', users.studentEnrollmentPaths.publicDirectory, 'Completed student registrations that selected a listed college.'],
      ['College invitation', users.studentEnrollmentPaths.invitation, 'Completed student registrations using an invitation.'],
      ['Unknown path', users.studentEnrollmentPaths.unknown, 'No recorded enrollment path. These counts do not measure landing-page conversion.']
    ]} />}
    {data.operations && <section className="card" aria-labelledby="sa-analytics-outcomes">
      <h2 id="sa-analytics-outcomes" className="card-title">Operational outcomes</h2>
      <dl className="sa-analytics-metrics">
        <div><dt>Completion among classified endings</dt><dd>
          <strong>{data.operations.classifiedTripEndings > 0
            ? returnPercent.format(trips.completed / data.operations.classifiedTripEndings)
            : 'No classified endings'}</strong>
          <span>{number.format(trips.completed)} of {number.format(data.operations.classifiedTripEndings)} classified endings · {number.format(data.operations.unclassifiedTripEndings)} unclassified excluded</span>
        </dd></div>
        <div><dt>New colleges with a completed trip</dt><dd>
          <strong>{data.operations.newlyRegisteredColleges > 0
            ? `${number.format(data.operations.newlyRegisteredCollegesWithCompletedTrip)} of ${number.format(data.operations.newlyRegisteredColleges)}`
            : 'No new colleges'}</strong>
          <span>Registered in this period; completed a qualifying trip by period end.</span>
        </dd></div>
      </dl>
    </section>}
    <MetricGroup heading="Current inventory · unaffected by date filters" values={currentTiles} />
    <section className="card sa-analytics-daily" aria-labelledby="sa-analytics-daily-heading">
      <h2 id="sa-analytics-daily-heading" className="card-title">Daily activity</h2>
      {daily.length === 0 || !daily.some((day) => day.registrations || day.tripsStarted || day.tripsCompleted)
        ? <p>No registrations or qualifying trip activity recorded for this period.</p>
        : <>
          <RegistrationTrend rows={daily} />
          <TripTrend rows={daily} />
          <details>
            <summary>Daily figures</summary>
            <table>
              <thead><tr><th scope="col">Date</th><th scope="col">Accounts</th><th scope="col">Starts</th><th scope="col">Completed</th></tr></thead>
              <tbody>{daily.map((day) => <tr key={day.date}>
                <th scope="row"><time dateTime={day.date}>{day.date}</time></th>
                <td>{number.format(day.registrations)}</td><td>{number.format(day.tripsStarted)}</td><td>{number.format(day.tripsCompleted)}</td>
              </tr>)}</tbody>
            </table>
          </details>
        </>}
    </section>
    <section className="card" aria-labelledby="sa-analytics-coverage">
      <h2 id="sa-analytics-coverage" className="card-title">User roles and coverage</h2>
      <p>{number.format(users.byRole.student)} students · {number.format(users.byRole.driver)} drivers · {number.format(users.byRole.admin)} college admins</p>
      {!engagement && <p>Meaningful activity and retention are not collected here. These counts cannot be used as DAU, WAU, MAU, conversions, or a return rate.</p>}
      {engagement && <EngagementSummary data={engagement} />}
    </section>
    <FounderReport data={data} />
  </>;
}

const returnPercent = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 });

function cohortShare(count: number, total: number) {
  return total ? `${returnPercent.format(count / total)} (${number.format(count)} of ${number.format(total)})` : 'Insufficient eligible signups';
}

function EngagementSummary({ data }: { data: NonNullable<FounderAnalytics['engagement']> }) {
  const values: [string, number | null][] = [
    ['Active accounts · 1 day', data.dailyActiveUsers],
    ['Active accounts · 7 days', data.weeklyActiveUsers],
    ['Active accounts · 30 days', data.monthlyActiveUsers],
    ['Students saving a route · 7 days', data.weeklyActiveStudents],
    ['First observed in selected period', data.firstObservedAccounts]
  ];
  return <>
    <p>Measured actions: student route saves and live route requests, driver trip starts, and College Admin assignment creation. Windows end on {data.windowEnd} IST. Data can be incomplete during interruptions. First observed is not lifetime activation.</p>
    {data.firstRecordedOn && <p>First retained record: {data.firstRecordedOn}.</p>}
    <dl className="sa-analytics-metrics">
      {values.map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd><strong>{value === null ? 'Insufficient history' : number.format(value)}</strong></dd>
      </div>)}
    </dl>
    {data.features && <section aria-labelledby="sa-feature-adoption">
      <h3 id="sa-feature-adoption">Feature adoption</h3>
      <dl className="sa-analytics-metrics">
        {([
          ['Students saving routes', data.features.studentRouteSavers],
          ['Students requesting live route views', data.features.studentLiveRouteViewers],
          ['Drivers starting production trips', data.features.driverTripStarters],
          ['College admins creating assignments', data.features.collegeAdminAssignmentCreators]
        ] as const).map(([label, value]) => <div key={label}>
          <dt>{label}</dt><dd><strong>{value === null ? 'Insufficient history' : number.format(value)}</strong></dd>
        </div>)}
      </dl>
    </section>}
    {data.acquisition && <section aria-labelledby="sa-source-breakdown">
      <h3 id="sa-source-breakdown">Tagged campaign sources</h3>
      <p>First observed campaign for eligible signed-in accounts, up to 30 days. Anonymous visits and landing-to-signup conversion aren’t measured.</p>
      {data.acquisition.length ? <dl className="sa-analytics-metrics">
        {data.acquisition.map(({ source, accounts }) => <div key={source}>
          <dt>{source}</dt><dd><strong>{number.format(accounts)}</strong></dd>
        </div>)}
      </dl> : <p>No eligible tagged accounts in this period.</p>}
    </section>}
    {data.signupCohort && <section aria-labelledby="sa-signup-cohort">
      <h3 id="sa-signup-cohort">Consented signup cohorts</h3>
      <p>Only self-service students who were eligible and opted in on signup day. Not representative of all signups.</p>
      <dl className="sa-analytics-metrics">
        <div><dt>Activated by Day 7</dt><dd><strong>{cohortShare(data.signupCohort.activatedWithinSevenDays, data.signupCohort.activationEligible)}</strong></dd></div>
        {data.signupCohort.returns.map(({ day, returnedAccounts, eligibleAccounts }) => <div key={day}>
          <dt>Signup Day {day} return</dt><dd><strong>{cohortShare(returnedAccounts, eligibleAccounts)}</strong></dd>
        </div>)}
      </dl>
    </section>}
    {data.retention && <RetentionSummary data={data.retention} />}
  </>;
}

type ObservedRetention = NonNullable<NonNullable<FounderAnalytics['engagement']>['retention']>;

function RetentionSummary({ data }: { data: ObservedRetention }) {
  return <>
    <h3>Observed retention</h3>
    <p>Returns on the exact day shown after an account’s first recorded action in retained data. Cohorts come from the selected period; only days closed by {data.snapshotThrough} IST count. This is not signup retention.</p>
    {data.firstEligibleCohortDay && <p>First observed cohort in the selected period: {data.firstEligibleCohortDay} IST.</p>}
    <dl className="sa-analytics-metrics">
      {data.returns.map(({ day, eligibleAccounts, returnedAccounts }) => <div key={day}>
        <dt>Day {day} return</dt>
        <dd>{eligibleAccounts === 0
          ? <strong>Insufficient history</strong>
          : <><strong>{returnPercent.format(returnedAccounts / eligibleAccounts)}</strong>
            <span>{number.format(returnedAccounts)} of {number.format(eligibleAccounts)} eligible accounts</span></>}
        </dd>
      </div>)}
    </dl>
  </>;
}

function MetricGroup({ heading, values }: { heading: string; values: [string, number, string][] }) {
  return <section className="sa-analytics-group">
    <h2>{heading}</h2>
    <dl className="sa-analytics-metrics">
      {values.map(([label, value, note]) => <div key={label}>
        <dt>{label}</dt>
        <dd><strong>{number.format(value)}</strong><span>{note}</span></dd>
      </div>)}
    </dl>
  </section>;
}

function RegistrationTrend({ rows }: { rows: FounderAnalytics['daily'] }) {
  const peak = Math.max(0, ...rows.map(({ registrations }) => registrations));
  if (!peak) return <p>No accounts were created on any day in this period.</p>;
  return <figure className="sa-analytics-trend">
    <figcaption>Accounts created by day · daily high {number.format(peak)}</figcaption>
    <div className="sa-analytics-bars" aria-hidden="true">
      {rows.map(({ date, registrations }) => <span key={date} style={{ height: `${100 * registrations / peak}%` }} />)}
    </div>
  </figure>;
}

function TripTrend({ rows }: { rows: FounderAnalytics['daily'] }) {
  const peak = Math.max(0, ...rows.flatMap(({ tripsStarted, tripsCompleted }) => [tripsStarted, tripsCompleted]));
  if (!peak) return <p>No qualifying trips started or completed in this period.</p>;
  const starts = rows.reduce((total, day) => total + day.tripsStarted, 0);
  const completions = rows.reduce((total, day) => total + day.tripsCompleted, 0);
  return <figure className="sa-analytics-trend">
    <figcaption>
      <strong>Trip starts and completions by day</strong>
      <span className="sa-analytics-trend-totals">{number.format(starts)} started · {number.format(completions)} completed · daily scale 0–{number.format(peak)}</span>
    </figcaption>
    <div className="sa-analytics-bars sa-analytics-bars-paired" aria-hidden="true">
      {rows.map(({ date, tripsStarted, tripsCompleted }) => <div key={date}>
        <span className="sa-analytics-started" style={{ height: `${100 * tripsStarted / peak}%` }} />
        <span className="sa-analytics-completed" style={{ height: `${100 * tripsCompleted / peak}%` }} />
      </div>)}
    </div>
    <ul className="sa-analytics-legend" aria-hidden="true">
      <li className="sa-analytics-started">Started</li>
      <li className="sa-analytics-completed">Completed</li>
    </ul>
    <p>Trips may complete on a different day from their start. Compare volumes, not a completion rate.</p>
  </figure>;
}
