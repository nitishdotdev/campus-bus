import { lazy, Suspense, useEffect, useState } from 'react';
import './overview.css';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { platformApi, type Overview } from '../../lib/platform';
import { usePlatformAuth } from '../../lib/platformAuth';
import { Wordmark } from '../../components/landing/Wordmark';
import { BrandedLoading, CampusBusLogo } from '../../components/brand/CampusBusLogo';
import { CollegesSection } from './PlatformColleges';
import type { OperationsView } from './PlatformOperations';
import { PlatformSettingsSection, SystemHealthSection } from './PlatformSystem';
import { AccountsSection, actionLabel } from './PlatformAccounts';

const FleetSection = lazy(() => import('./PlatformFleet').then((m) => ({ default: m.FleetSection })));
const OperationsSection = lazy(() => import('./PlatformOperations').then((m) => ({ default: m.OperationsSection })));

const AnalyticsSection = lazy(() => import('./PlatformAnalytics').then((m) => ({ default: m.PlatformAnalytics })));

const FeedbackSection = lazy(() => import('./PlatformFeedback').then((m) => ({ default: m.PlatformFeedback })));

type View = 'feedback' | 'analytics' | 'overview' | 'colleges' | 'accounts' | 'fleet' | 'system-health' | 'settings' | OperationsView;
const VIEW_GROUPS: { label: string; views: { id: View; label: string }[] }[] = [
  { label: 'Operations', views: [
    { id: 'overview', label: 'Overview' },
    { id: 'incidents', label: 'Incidents' },
    { id: 'system-health', label: 'System health' },
    { id: 'fleet', label: 'Fleet' }
  ] },
  { label: 'Campus management', views: [
    { id: 'colleges', label: 'Colleges' },
    { id: 'accounts', label: 'Accounts' },
    { id: 'routes', label: 'Routes and schedules' },
    { id: 'trips', label: 'Trips' },
    { id: 'assignments', label: 'Assignments' },
    { id: 'announcements', label: 'Announcements' }
  ] },
  { label: 'Growth', views: [
    { id: 'analytics', label: 'Analytics' },
    { id: 'feedback', label: 'Feedback' }
  ] },
  { label: 'Security and settings', views: [
    { id: 'audit', label: 'Audit log' },
    { id: 'settings', label: 'Settings' }
  ] }
];
const VIEWS = VIEW_GROUPS.flatMap(({ views }) => views);

export function PlatformDashboard() {
  const { status, user, signOut, reportError } = usePlatformAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view: View = VIEWS.find(({ id }) => id === requested)?.id ?? 'overview';
  const selectView = (id: string) => setParams(id === 'overview' ? {} : { view: id });
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  if (status === 'checking') return <BrandedLoading>Checking your session…</BrandedLoading>;
  if (status === 'signedOut') return <Navigate to="/signin?role=admin" replace />;

  async function switchToCollegeAdmin() {
    setSwitchError(null);
    setSwitching(true);
    try {
      await platformApi.switchToCollege();
      // A full load lets the College Admin app re-read its own session, which is now college scope.
      window.location.assign('/admin');
    } catch (err) {
      if (reportError(err)) return;
      setSwitchError(err instanceof ApiError ? err.message : 'Switching failed. Try again.');
      setSwitching(false);
    }
  }

  return (
    <div className="sa-shell">
      <header className="sa-header">
        <div className="sa-brand">
          <CampusBusLogo size={40} />
          <span className="cb-auth-brand-name"><Wordmark /></span>
          <span className="sa-badge">Super Admin</span>
        </div>
        <div className="sa-session">
          <span className="sa-user">{user?.fullName}</span>
          <button className="btn" type="button" onClick={switchToCollegeAdmin} disabled={switching}>
            {switching ? 'Switching…' : 'Switch to College Admin'}
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => void signOut()}>Sign out</button>
        </div>
      </header>

      {switchError && <p className="alert alert-error" role="alert">{switchError}</p>}

      <nav className="sa-nav" aria-label="Super Admin sections">
        <div className="sa-nav-buttons">
          {VIEW_GROUPS.map((group) => (
            <div key={group.label} className="sa-nav-group" role="group" aria-label={group.label}>
              <span className="sa-nav-group-label" aria-hidden="true">{group.label}</span>
              <div className="sa-nav-group-actions">
                {group.views.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn sa-tab${view === id ? ' sa-tab-active' : ''}`}
                    aria-current={view === id ? 'page' : undefined}
                    onClick={() => selectView(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <form className="sa-nav-picker" onSubmit={(event) => {
          event.preventDefault();
          const nextView = new FormData(event.currentTarget).get('section');
          if (typeof nextView === 'string' && nextView !== view) selectView(nextView);
        }}>
          <label>
            Section
            <select key={view} name="section" defaultValue={view}>
              {VIEW_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.views.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <button className="btn" type="submit">Go</button>
        </form>
      </nav>

      <main className="sa-main" id="main">
        <Suspense key={view} fallback={<p className="page-loading" role="status">Loading section…</p>}>
          <DashboardSection view={view} />
        </Suspense>
      </main>
    </div>
  );
}

function DashboardSection({ view }: { view: View }) {
  switch (view) {
    case 'overview': return <OverviewSection />;
    case 'analytics': return <AnalyticsSection />;
    case 'feedback': return <FeedbackSection />;
    case 'colleges': return <CollegesSection />;
    case 'accounts': return <AccountsSection />;
    case 'fleet': return <FleetSection />;
    case 'system-health': return <SystemHealthSection />;
    case 'settings': return <PlatformSettingsSection />;
    default: return <OperationsSection key={view} view={view} />;
  }
}

function OverviewSection() {
  const [revision, refresh] = useState(0);
  const [received, setReceived] = useState('');
  const [pending, setPending] = useState(true);
  const { reportError } = usePlatformAuth();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    platformApi
      .overview()
      .then((r) => { if (active) {
          setData(r);
          setReceived(new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }));
        } })
      .catch((err: unknown) => {
        if (!active || reportError(err)) return;
        setError(err instanceof ApiError ? err.message : 'The overview could not be loaded.');
      }).finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [reportError, revision]);

  if (error) return <div role="alert" className="alert alert-error">{error} <button type="button" className="btn" onClick={() => { setError(null); setPending(true); refresh(n => n + 1); }}>Retry overview</button></div>;
  if (!data) return <p className="page-loading" role="status">Loading the overview…</p>;

  const c = data.counts;
  const tiles: { label: string; value: number; note?: string }[] = [
    { label: 'Students', value: c.students },
    { label: 'Drivers', value: c.drivers },
    { label: 'College admins', value: c.college_admins },
    { label: 'Buses in service', value: c.buses_active, note: `of ${c.buses_total}` },
    { label: 'Trips running now', value: c.trips_live },
    { label: 'Trips completed', value: c.trips_completed },
    { label: 'Ended administratively', value: c.trips_ended_administratively, note: 'not counted as completed' },
    { label: 'Open incidents', value: c.incidents_open }
  ];

  return (
    <div className="sa-overview">
      <section className="sa-brief" aria-label="Operations snapshot">
        <header>
          <h1>Network operations</h1>
          <button className="btn" type="button" disabled={pending} onClick={() => { setError(null); setPending(true); refresh(n => n + 1); }}>
            {pending ? 'Refreshing…' : 'Refresh totals'}
          </button>
        </header>
        <p role="status">Last checked {received} IST · Open Fleet for live tracking</p>
        <div className="sa-brief-links">
          <Link to="?view=incidents"><strong>{c.incidents_open}</strong> Review open incidents →</Link>
          <Link to="?view=fleet"><strong>{c.trips_live}</strong> Monitor active trips →</Link>
          <Link to="?view=colleges">Manage colleges and enrollment →</Link>
          <Link to="?view=system-health">Check GPS and database health →</Link>
        </div>
      </section>
      <section aria-labelledby="sa-stats-title">
        <h2 id="sa-stats-title">Platform totals</h2>
        <ul className="sa-tiles">
          {tiles.map((t) => (
            <li key={t.label} className="card sa-tile">
              <span className="sa-tile-value">{t.value}</span>
              <span className="sa-tile-label">{t.label}</span>
              {t.note && <span className="muted">{t.note}</span>}
            </li>
          ))}
        </ul>
      </section>

      <div className="sa-two-col">
        <section className="card" aria-labelledby="sa-recent-colleges">
          <h2 id="sa-recent-colleges" className="card-title">Newest colleges</h2>
          {data.recentColleges.length === 0 ? (
            <p className="muted">No colleges yet. Create one from the Colleges section.</p>
          ) : (
            <ul className="sa-list">
              {data.recentColleges.map((col) => (
                <li key={col.id}><strong>{col.name}</strong> <span className="muted">({col.slug})</span></li>
              ))}
            </ul>
          )}
        </section>

        <section className="card" aria-labelledby="sa-recent-activity">
          <h2 id="sa-recent-activity" className="card-title">Recent platform activity</h2>
          <Link to="?view=audit">Review audit log and outcomes →</Link>
          {data.recentActivity.length === 0 ? (
            <p className="muted">No activity recorded yet.</p>
          ) : (
            <ul className="sa-list">
              {data.recentActivity.map((a, i) => (
                <li key={`${a.at}-${i}`}>
                  <strong>{actionLabel(a.action)}</strong> <span className="muted">{new Date(a.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
