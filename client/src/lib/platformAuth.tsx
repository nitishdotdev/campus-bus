// Session state for the Super Admin area only. It shares the session cookie with the rest of the app but
// keeps its own state, and it accepts a session only when the server reports platform scope with access.
//
// Inactivity. The server is the authority: a platform session ends after 15 minutes without a user-driven request,
// and 8 hours after sign-in regardless of activity. This provider mirrors those deadlines so the operator is warned
// before the server ends the session. Only real interaction (pointer or keyboard input) is reported, throttled to one
// report per minute. Background checks never report activity, so an open tab cannot keep an unattended session alive.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, setCsrfToken } from './api';
import { platformApi, type PlatformActivity, type PlatformSignInResult } from './platform';

export const SESSION_ENDED = 'Your session ended. Sign in again.';
export const INACTIVITY_ENDED = 'Your session ended after 15 minutes of inactivity. Sign in again.';
export const ABSOLUTE_ENDED = 'Your platform session reached its 8-hour limit. Sign in again.';
export const ACTIVITY_REPORT_MS = 60_000;
export const INACTIVITY_WARNING_MS = 2 * 60_000;
const RECHECK_MS = 60_000;
const TICK_MS = 1_000;

type Status = 'checking' | 'signedOut' | 'signedIn';

interface Deadlines {
  /** Epoch milliseconds at which the server ends the session for inactivity. */
  idleAt: number;
  /** Epoch milliseconds at which the server ends the session regardless of activity. */
  absoluteAt: number;
}

interface PlatformAuthState {
  status: Status;
  user: PlatformSignInResult['user'] | null;
  notice: string | null;
  deadlines: Deadlines | null;
  establish(result: PlatformSignInResult): void;
  /** Ends the local session state. Pass a notice to explain why the operator was sent back to sign-in. */
  expire(notice?: string): void;
  /** Returns true when the error ended the session, so the caller can stop showing a retry. */
  reportError(err: unknown): boolean;
  /** Reports user-driven activity now and refreshes the deadlines from the server. */
  extendSession(): Promise<void>;
  signOut(): Promise<void>;
  clearNotice(): void;
}

const PlatformAuthContext = createContext<PlatformAuthState | null>(null);

/**
 * True only when the server reports that the session itself has ended. A 401 with any other code, such as a wrong
 * password or authenticator code during re-authentication, is an ordinary failure and must not sign the operator out.
 */
export function isSessionEnded(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED';
}

function toDeadlines(activity: PlatformActivity): Deadlines {
  return { idleAt: new Date(activity.idleExpiresAt).getTime(), absoluteAt: new Date(activity.absoluteExpiresAt).getTime() };
}

export function PlatformAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('checking');
  const [user, setUser] = useState<PlatformSignInResult['user'] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deadlines, setDeadlines] = useState<Deadlines | null>(null);
  const epoch = useRef(0);
  const lastReport = useRef(0);

  const expire = useCallback((message?: string) => {
    epoch.current += 1;
    setCsrfToken(null);
    setUser(null);
    setDeadlines(null);
    setStatus('signedOut');
    setNotice(message ?? null);
  }, []);

  const establish = useCallback((result: PlatformSignInResult) => {
    epoch.current += 1;
    setCsrfToken(result.csrfToken);
    setUser(result.user);
    setNotice(null);
    setStatus('signedIn');
  }, []);

  /** Reports user activity and mirrors the server's deadlines. A session the server has ended is expired locally. */
  const reportActivity = useCallback(async () => {
    lastReport.current = Date.now();
    try {
      const activity = await platformApi.activity();
      setDeadlines(toDeadlines(activity));
    } catch (err) {
      if (isSessionEnded(err)) expire(INACTIVITY_ENDED);
    }
  }, [expire]);

  const extendSession = useCallback(async () => {
    await reportActivity();
  }, [reportActivity]);

  useEffect(() => {
    let active = true;
    const current = epoch.current;
    platformApi
      .session()
      .then((session) => {
        if (!active || current !== epoch.current) return;
        if (session.scope === 'platform' && session.platformAccess) {
          setCsrfToken(session.csrfToken);
          setUser(session.user);
          setStatus('signedIn');
        } else {
          setStatus('signedOut');
        }
      })
      .catch(() => {
        if (active && current === epoch.current) setStatus('signedOut');
      });
    return () => {
      active = false;
    };
  }, []);

  // Once signed in, learn the server's deadlines. Opening the page is a user action, so this report is allowed.
  useEffect(() => {
    if (status !== 'signedIn' || deadlines !== null) return;
    void reportActivity();
  }, [status, deadlines, reportActivity]);

  // Real interaction refreshes the idle clock, at most once per report interval.
  useEffect(() => {
    if (status !== 'signedIn') return undefined;
    const onInteraction = () => {
      if (Date.now() - lastReport.current >= ACTIVITY_REPORT_MS) void reportActivity();
    };
    document.addEventListener('pointerdown', onInteraction);
    document.addEventListener('keydown', onInteraction);
    return () => {
      document.removeEventListener('pointerdown', onInteraction);
      document.removeEventListener('keydown', onInteraction);
    };
  }, [status, reportActivity]);

  // Local enforcement of the deadlines the server reported. The server still ends the session by itself.
  useEffect(() => {
    if (status !== 'signedIn' || !deadlines) return undefined;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now >= deadlines.absoluteAt) expire(ABSOLUTE_ENDED);
      else if (now >= deadlines.idleAt) expire(INACTIVITY_ENDED);
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [status, deadlines, expire]);

  // A session can expire while the operator is reading. Check it again on an interval. This check is background
  // traffic: it never reports activity.
  useEffect(() => {
    if (status !== 'signedIn') return undefined;
    const timer = window.setInterval(() => {
      platformApi
        .session()
        .then((session) => {
          if (!(session.scope === 'platform' && session.platformAccess)) expire(SESSION_ENDED);
        })
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 401) expire(SESSION_ENDED);
        });
    }, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [status, expire]);

  const reportError = useCallback(
    (err: unknown) => {
      if (isSessionEnded(err)) {
        expire(SESSION_ENDED);
        return true;
      }
      return false;
    },
    [expire]
  );

  const signOut = useCallback(async () => {
    try {
      await platformApi.logout();
    } finally {
      expire(undefined);
    }
  }, [expire]);

  const clearNotice = useCallback(() => setNotice(null), []);

  const value = useMemo<PlatformAuthState>(
    () => ({ status, user, notice, deadlines, establish, expire, reportError, extendSession, signOut, clearNotice }),
    [status, user, notice, deadlines, establish, expire, reportError, extendSession, signOut, clearNotice]
  );
  return <PlatformAuthContext.Provider value={value}>{children}</PlatformAuthContext.Provider>;
}

export function usePlatformAuth(): PlatformAuthState {
  const value = useContext(PlatformAuthContext);
  if (!value) throw new Error('usePlatformAuth must be used inside PlatformAuthProvider');
  return value;
}

