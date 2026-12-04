import { Link, Navigate } from 'react-router-dom';
import { HOME_BY_ROLE, useAuth } from '../lib/auth';

export function Landing() {
  const { user, loading } = useAuth();
  if (!loading && user) return <Navigate to={HOME_BY_ROLE[user.role]} replace />;
  return (
    <div className="landing">
      <header className="topbar">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">CB</span>
          <span>CampusBus</span>
        </Link>
        <div className="topbar-end">
          <Link className="btn btn-ghost" to="/signin">Sign in</Link>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="hero">
        <p className="eyebrow">RKGIT, Ghaziabad</p>
        <h1 className="hero-title">Find your campus bus. <span className="highlight">See it move.</span></h1>
        <p className="lead">
          Routes, stops and schedules in one place. Live positions come from the bus driver's phone while a trip is
          running, and show when the signal is weak, stale or unavailable.
        </p>
        <div className="cta-row">
          <Link className="btn btn-primary" to="/signin">Sign in</Link>
          <Link className="btn" to="/signup">Create student account</Link>
        </div>
        <ul className="feature-list">
          <li className="card">
            <h2>Students</h2>
            <p>Browse routes, watch the bus on the map and read service alerts.</p>
          </li>
          <li className="card">
            <h2>Drivers</h2>
            <p>Accounts are issued by the transport office. Location is shared only during an active trip.</p>
          </li>
          <li className="card">
            <h2>Transport office</h2>
            <p>Manage buses, routes, stops, schedules and incidents.</p>
          </li>
        </ul>
        <p className="fineprint">Routes and schedules shown in demo environments are placeholders and are not verified.</p>
      </main>
    </div>
  );
}
