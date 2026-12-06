import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Role } from '@campusbus/shared';
import { api, setCsrfToken } from './api';

export interface SessionUser {
  id: number;
  email: string;
  fullName: string;
  role: Role;
}

/** Server response shape shared by sign-in, sign-up, session check and password change. */
interface SessionResponse {
  user: SessionUser;
  mustChangePassword?: boolean;
  csrfToken: string;
}

interface AuthState {
  user: SessionUser | null;
  /** True after an administrator issued a temporary password; the user must change it first. */
  mustChangePassword: boolean;
  loading: boolean;
  signIn: (email: string, password: string, role: Role) => Promise<{ user: SessionUser; mustChangePassword: boolean }>;
  signUp: (email: string, fullName: string, password: string, invitation?: string) => Promise<SessionUser>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [mustChangePassword, setMustChange] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api<SessionResponse>('GET', '/api/auth/me')
      .then((r) => {
        if (!active) return;
        setCsrfToken(r.csrfToken);
        setUser(r.user);
        setMustChange(Boolean(r.mustChangePassword));
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string, role: Role) => {
    const r = await api<SessionResponse>('POST', '/api/auth/login', { email, password, role });
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(Boolean(r.mustChangePassword));
    return { user: r.user, mustChangePassword: Boolean(r.mustChangePassword) };
  }, []);

  const signUp = useCallback(async (email: string, fullName: string, password: string, invitation?: string) => {
    const r = await api<SessionResponse>('POST', '/api/auth/signup', { email, fullName, password, invitation });
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
    return r.user;
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const r = await api<SessionResponse>('POST', '/api/auth/change-password', { currentPassword, newPassword });
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('POST', '/api/auth/logout', {});
    } finally {
      setCsrfToken(null);
      setUser(null);
      setMustChange(false);
    }
  }, []);

  const value = useMemo(
    () => ({ user, mustChangePassword, loading, signIn, signUp, changePassword, signOut }),
    [user, mustChangePassword, loading, signIn, signUp, changePassword, signOut]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export const HOME_BY_ROLE: Record<Role, string> = {
  student: '/student',
  driver: '/driver',
  admin: '/admin'
};

export const PASSWORD_CHANGE_PATH = '/account/password';

export const STUDENT_TRACKING_PATH = '/student#live-panel';
const trackingIntent = 'intent=tracking';

export function prefersTracking(params: URLSearchParams) {
  return params.get('intent') === 'tracking';
}

export function studentAuthPath(path: '/signup' | '/signin?role=student', tracking: boolean) {
  if (!tracking) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${trackingIntent}`;
}

export function accountDestination(role: Role, mustChangePassword = false, tracking = false) {
  const openTracking = role === 'student' && tracking;
  if (mustChangePassword) return openTracking ? `${PASSWORD_CHANGE_PATH}?${trackingIntent}` : PASSWORD_CHANGE_PATH;
  return openTracking ? STUDENT_TRACKING_PATH : HOME_BY_ROLE[role];
}
