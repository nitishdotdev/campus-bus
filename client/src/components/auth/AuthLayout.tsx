import { Wordmark } from '../landing/Wordmark';
import { useState, type ReactNode } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import type { Role } from '@campusbus/shared';
import { accountDestination, prefersTracking, useAuth } from '../../lib/auth';
import { Accent, RolePortrait } from '../landing/Artwork';
import { CampusBusLogo } from '../brand/CampusBusLogo';

export const roleNames = { student: 'Student', driver: 'Driver', admin: 'Admin' } as const;

export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');

  function toggle() {
    const next = dark ? 'light' : 'dark';
    setDark(!dark);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('campusbus-theme', next);
    } catch {
      // The theme remains active for this page session when storage is unavailable.
    }
  }

  return (
    <button type="button" className="cb-theme" aria-label="Dark theme" aria-pressed={dark} onClick={toggle}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {dark ? <path d="M20.5 15.2A8.5 8.5 0 0 1 8.8 3.5 9 9 0 1 0 20.5 15.2Z" /> :
          <><circle cx="12" cy="12" r="4.5" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>}
      </svg>
    </button>
  );
}

function AuthBrand() {
  return <Link to="/" className="cb-auth-brand" aria-label="CampusBus"><CampusBusLogo size={48} /><span className="cb-auth-brand-name"><Wordmark /></span></Link>;
}

export function AuthLayout({ children, selection = false }: { children: ReactNode; selection?: boolean }) {
  return (
    <div className="cb-auth">
      <header className="cb-auth-header">
        <Link to={selection ? '/' : '/choose-role'}><span aria-hidden="true">← </span>{selection ? 'Back to Home' : 'Back to Role Selection'}</Link>
        <ThemeToggle />
      </header>
      <AuthBrand />
      {children}
    </div>
  );
}

export function AuthPortrait({ role }: { role: Role }) {
  return (
    <div className="cb-role-art">
      <div className="cb-portrait"><RolePortrait role={role} /><Accent className="cb-portrait-accent" /></div>
      <span className="cb-role-label">{roleNames[role]}</span>
    </div>
  );
}

export function AuthForm({ title, role, children }: { title: string; role?: Role; children: ReactNode }) {
  return (
    <AuthLayout>
      <main id="main" tabIndex={-1} className={`cb-form-card cb-role-${role ?? 'student'}`}>
        {role && <AuthPortrait role={role} />}
        <div className="cb-form-content">
          <h1>{title}</h1>
          {children}
        </div>
      </main>
    </AuthLayout>
  );
}

export function PublicAuth({ children }: { children: ReactNode }) {
  const { user, loading, mustChangePassword } = useAuth();
  const [params] = useSearchParams();
  if (!loading && user) {
    return <Navigate to={accountDestination(user.role, mustChangePassword, prefersTracking(params))} replace />;
  }
  return children;
}
