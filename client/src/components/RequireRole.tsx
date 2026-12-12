import { Navigate } from 'react-router-dom';
import type { Role } from '@campusbus/shared';
import { HOME_BY_ROLE, PASSWORD_CHANGE_PATH, useAuth } from '../lib/auth';
import type { ReactNode } from 'react';
import { BrandedLoading } from './brand/CampusBusLogo';

export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { user, mustChangePassword, loading } = useAuth();
  if (loading) return <BrandedLoading />;
  if (!user) return <Navigate to={`/signin?role=${role}`} replace />;
  if (mustChangePassword) return <Navigate to={PASSWORD_CHANGE_PATH} replace />;
  if (user.role !== role) return <Navigate to={HOME_BY_ROLE[user.role]} replace />;
  return <>{children}</>;
}
