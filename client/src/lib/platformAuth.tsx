// Session state for the Super Admin area only. It shares the session cookie with the rest of the app but
// keeps its own state, and it accepts a session only when the server reports platform scope with access.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, setCsrfToken } from './api';
import { platformApi, type PlatformSignInResult } from './platform';

export const SESSION_ENDED = 'Your session ended. Sign in again.';
const RECHECK_MS = 60_000;

type Status = 'checking' | 'signedOut' | 'signedIn';

interface PlatformAuthState {
  status: Status;
  user: PlatformSignInResult['user'] | null;
  notice: string | null;
  establish(result: PlatformSignInResult): void;
  /** Ends the local session state. Pass a notice to explain why the operator was sent back to sign-in. */
  expire(notice?: string): void;
  /** Returns true when the error ended the session, so the caller can stop showing a retry. */
  reportError(err: unknown): boolean;
  signOut(): Promise<void>;
  clearNotice(): void;
}

const PlatformAuthContext = createContext<PlatformAuthState | null>(null);

export function PlatformAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('checking');
  const [user, setUser] = useState<PlatformSignInResult['user'] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const epoch = useRef(0);

  const expire = useCallback((message?: string) => {
    epoch.current += 1;
    setCsrfToken(null);
    setUser(null);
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

  // A session can expire while the operator is reading. Check it again on an interval.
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
      if (err instanceof ApiError && err.status === 401) {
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
    () => ({ status, user, notice, establish, expire, reportError, signOut, clearNotice }),
    [status, user, notice, establish, expire, reportError, signOut, clearNotice]
  );
  return <PlatformAuthContext.Provider value={value}>{children}</PlatformAuthContext.Provider>;
}

export function usePlatformAuth(): PlatformAuthState {
  const value = useContext(PlatformAuthContext);
  if (!value) throw new Error('usePlatformAuth must be used inside PlatformAuthProvider');
  return value;
}
