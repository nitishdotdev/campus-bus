import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useState, type ReactNode } from 'react';
import { useAuth } from '../lib/auth';
import { ThemeToggle } from './auth/AuthLayout';
import { CampusBusLogo } from './brand/CampusBusLogo';

export interface NavItem {
  to: string;
  label: string;
}

export function Shell({ title, nav, children }: { title: string; nav: NavItem[]; children: ReactNode }) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSignOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOut();
      navigate('/', { replace: true });
    } catch {
      setError('Sign-out failed. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          <CampusBusLogo size={32} />
          <span>CampusBus</span>
        </Link>
        <nav aria-label="Primary" className="topnav">
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/admin' || n.to === '/student' || n.to === '/driver'} className={({ isActive }) => (isActive ? 'navlink active' : 'navlink')}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-end">
          <span className="who" title={user?.email}>{user?.fullName}</span>
          <ThemeToggle />
          <button type="button" className="btn btn-ghost" onClick={onSignOut} disabled={busy}>
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <main id="main" tabIndex={-1} className="page">
        <h1 className="page-title">{title}</h1>
        {children}
      </main>
    </div>
  );
}
