import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import type { Role } from '@campusbus/shared';
import { api, ApiError, isDemoPath, setCsrfToken } from './api';
import type { MfaChallenge } from './platform';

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
  scope?: 'college' | 'platform';
}

type SignInResult = { user: SessionUser; mustChangePassword: boolean } | { mfa: MfaChallenge };

export interface AuthState {
  user: SessionUser | null;
  /** True after an administrator issued a temporary password; the user must change it first. */
  mustChangePassword: boolean;
  loading: boolean;
  reconnecting?: boolean;
  sessionUnavailable?: boolean;
  retrySession?: () => void;
  signIn: (email: string, password: string, role: Role, enrollmentToken?: string) => Promise<SignInResult>;
  signUp: (email: string, fullName: string, password: string, enrollment: { invitation: string } | { collegeSlug: string }) => Promise<SessionUser>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [mustChangePassword, setMustChange] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [readRevision, setReadRevision] = useState(0);
  const retrySession = useCallback(() => setReadRevision(value => value + 1), []);
  const inDemo = isDemoPath(useLocation().pathname);
  // Advanced by every action that changes the session. A session check started before the change
  // was sent without the new cookie, so its answer must not overwrite the result of that action.
  const sessionEpoch = useRef(0);

  useEffect(() => {
    // Keep the real account state intact while the demo provides its own
    // context. Probe only on genuine routes, including after leaving a demo.
    if (inDemo) return;
    const controller = new AbortController();
    const epoch = sessionEpoch.current;
    const isCurrent = () => !controller.signal.aborted && !isDemoPath() && epoch === sessionEpoch.current;
    let retryTimer: number | undefined;
    const started = Date.now();
    const delays = [500, 1000];
    setLoading(true);
    setReconnecting(false);
    setSessionUnavailable(false);

    async function check(attempt: number) {
      if (!isCurrent()) return;
      try {
        const response = await api<SessionResponse>('GET', '/api/auth/me', undefined, controller.signal);
        if (!isCurrent()) return;
        if (response.scope === 'platform') {
          setUser(null);
          setMustChange(false);
        } else {
          setCsrfToken(response.csrfToken);
          setUser(response.user);
          setMustChange(Boolean(response.mustChangePassword));
        }
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof ApiError && [0, 502, 503, 504].includes(error.status)) {
          // Retry a fast transient read, never an authorization denial or a write.
          const delay = delays[attempt];
          if (delay !== undefined && Date.now() - started + delay < 15_000) {
            setReconnecting(true);
            retryTimer = window.setTimeout(() => void check(attempt + 1), delay);
            return;
          }
          // A health failure is not evidence that the cookie or user is invalid.
          setSessionUnavailable(true);
        } else {
          setUser(null);
          setMustChange(false);
        }
      }
      setReconnecting(false);
      setLoading(false);
    }

    void check(0);
    return () => {
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      controller.abort();
    };
  }, [inDemo, readRevision]);

  const signIn = useCallback(async (email: string, password: string, role: Role, enrollmentToken?: string) => {
    sessionEpoch.current += 1;
    const r = await api<SessionResponse | { mfa: MfaChallenge }>('POST', '/api/auth/login', {
      email, password, role, ...(enrollmentToken ? { enrollmentToken } : {})
    });
    if ('mfa' in r) return r;
    sessionEpoch.current += 1;
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(Boolean(r.mustChangePassword));
    setSessionUnavailable(false);
    setReconnecting(false);
    setLoading(false);
    return { user: r.user, mustChangePassword: Boolean(r.mustChangePassword) };
  }, []);

  const signUp = useCallback(async (email: string, fullName: string, password: string, enrollment: { invitation: string } | { collegeSlug: string }) => {
    sessionEpoch.current += 1;
    const r = await api<SessionResponse>('POST', '/api/auth/signup', { email, fullName, password, ...enrollment });
    sessionEpoch.current += 1;
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
    setSessionUnavailable(false);
    setReconnecting(false);
    setLoading(false);
    return r.user;
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    sessionEpoch.current += 1;
    const r = await api<SessionResponse>('POST', '/api/auth/change-password', { currentPassword, newPassword });
    sessionEpoch.current += 1;
    setCsrfToken(r.csrfToken);
    setUser(r.user);
    setMustChange(false);
  }, []);

  const signOut = useCallback(async () => {
    sessionEpoch.current += 1;
    try {
      await api('POST', '/api/auth/logout', {});
    } finally {
      sessionEpoch.current += 1;
      setCsrfToken(null);
      setUser(null);
      setMustChange(false);
    }
  }, []);

  const value = useMemo(
    () => ({ user, mustChangePassword, loading, reconnecting, sessionUnavailable, retrySession, signIn, signUp, changePassword, signOut }),
    [user, mustChangePassword, loading, reconnecting, sessionUnavailable, retrySession, signIn, signUp, changePassword, signOut]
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
