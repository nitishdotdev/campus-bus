import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Role } from '@campusbus/shared';
import { api, ApiError, SESSION_EXPIRED, setCsrfToken } from './api';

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
  sessionUnavailable: boolean;
  retrySession: () => void;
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

  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [version, setVersion] = useState(0);
  const generation = useRef(0);
  const clearSession = useCallback(() => {
    generation.current++;
    setCsrfToken(null);
    setUser(null);
    setMustChange(false);
    setSessionUnavailable(false);
    setLoading(false);
  }, []);
  const retrySession = useCallback(() => {
    generation.current++;
    setLoading(true);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    window.addEventListener(SESSION_EXPIRED, clearSession);
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) retrySession(); };
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener(SESSION_EXPIRED, clearSession);
      window.removeEventListener('pageshow', onShow);
    };
  }, [clearSession, retrySession]);

  useEffect(() => {
    const ticket = ++generation.current;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && ticket === generation.current;
    api<SessionResponse>('GET', '/api/auth/me', undefined, controller.signal)
      .then((r) => {
        if (!current()) return;
        setCsrfToken(r.csrfToken);
        setUser(r.user);
        setMustChange(Boolean(r.mustChangePassword));
        setSessionUnavailable(false);
      })
      .catch((error: unknown) => {
        if (!current()) return;
        if (error instanceof ApiError && error.status === 401 && error.code === 'UNAUTHENTICATED') clearSession();
        else setSessionUnavailable(true);
      })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [version, clearSession]);

  const signIn = useCallback(async (email: string, password: string, role: Role) => {
    const r = await api<SessionResponse>('POST', '/api/auth/login', { email, password, role });
    generation.current++;
    setSessionUnavailable(false);
    setLoading(false);
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(Boolean(r.mustChangePassword));
    return { user: r.user, mustChangePassword: Boolean(r.mustChangePassword) };
  }, []);

  const signUp = useCallback(async (email: string, fullName: string, password: string, invitation?: string) => {
    const r = await api<SessionResponse>('POST', '/api/auth/signup', { email, fullName, password, invitation });
    generation.current++;
    setSessionUnavailable(false);
    setLoading(false);
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
    return r.user;
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const r = await api<SessionResponse>('POST', '/api/auth/change-password', { currentPassword, newPassword });
    generation.current++;
    setSessionUnavailable(false);
    setLoading(false);
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('POST', '/api/auth/logout', {});
    } catch (error) {
      // Only a confirmed end (or an already-expired session) permits a success state.
      if (!(error instanceof ApiError && error.status === 401 && error.code === 'UNAUTHENTICATED')) throw error;
    }
    // End the private document, sockets and React caches together. Do not race a role guard
    // redirect against a second navigation in each dashboard's click handler.
    window.location.replace('/');
    clearSession();
  }, [clearSession]);

  const value = useMemo(
    () => ({ user, mustChangePassword, loading, sessionUnavailable, retrySession, signIn, signUp, changePassword, signOut }),
    [user, mustChangePassword, loading, sessionUnavailable, retrySession, signIn, signUp, changePassword, signOut]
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
