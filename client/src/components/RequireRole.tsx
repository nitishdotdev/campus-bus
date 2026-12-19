import { Navigate } from 'react-router-dom';
import type { Role } from '@campusbus/shared';
import { HOME_BY_ROLE, PASSWORD_CHANGE_PATH, useAuth } from '../lib/auth';
import type { ReactNode } from 'react';
import { BrandedLoading } from './brand/CampusBusLogo';

export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, mustChangePassword, loading, reconnecting, sessionUnavailable, retrySession } = useAuth();
  if (loading) return reconnecting ? <BrandedLoading>Reconnecting to CampusBus…</BrandedLoading> : <BrandedLoading />;
  if (sessionUnavailable) return (
    <main id="main" className="page">
      <h1>CampusBus is temporarily unavailable</h1>
      <p role="status">We could not check your session. Try again to reconnect.</p>
      <button className="btn btn-primary" type="button" onClick={retrySession}>Try again</button>
    </main>
  );
  if (!user) return <Navigate to={`/signin?role=${role}`} replace />;
  if (mustChangePassword) return <Navigate to={PASSWORD_CHANGE_PATH} replace />;
  if (user.role !== role) return <Navigate to={HOME_BY_ROLE[user.role]} replace />;
  return <>{children}</>;
}
