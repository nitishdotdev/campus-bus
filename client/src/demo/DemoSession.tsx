import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, setDemoTransport } from '../lib/api';
import { AuthContext, type AuthState, type SessionUser } from '../lib/auth';
import { PathBaseContext } from '../lib/rolePath';
import { handleDemoRequest } from './adapter';
import { endDemoWorkspace, ensureDemoWorkspace, isDemoExpired, startDemoWorkspace } from './store';
import './demo.css';

// The visitor's demo session. It supplies a synthetic signed-in student to the real Student dashboard,
// routes API calls to the in-memory demo transport, and shows the Demo Mode bar. The real session cookie,
// CSRF token and production sockets are never read or changed while this is mounted.

const DEMO_STUDENT: SessionUser = {
  id: 0,
  email: 'student@demo.example',
  fullName: 'Demo Student',
  role: 'student'
};

const EXPIRY_CHECK_MS = 15_000;

function refused(): never {
  throw new ApiError(403, 'DEMO_ONLY', 'Real sign-in is not available in the demo.');
}

interface DemoStudentSessionProps {
  children: ReactNode;
}

export function DemoStudentSession({ children }: DemoStudentSessionProps) {
  const navigate = useNavigate();
  const [generation, setGeneration] = useState(0);
  const [ended, setEnded] = useState(false);

  // Keeps a running workspace when the visitor moves between demo pages; starts one otherwise.
  useState(ensureDemoWorkspace);

  useEffect(() => {
    const check = () => setEnded(isDemoExpired());
    check();
    const timer = setInterval(check, EXPIRY_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  // Layout effects run before child effects, so the dashboard's first requests already use the demo transport.
  useLayoutEffect(() => {
    setDemoTransport(handleDemoRequest);
    return () => setDemoTransport(null);
  }, []);

  // Demo pages are for visitors to try, not for search engines to index.
  useLayoutEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    meta.setAttribute('data-demo-robots', '');
    document.head.append(meta);
    return () => meta.remove();
  }, []);

  const auth = useMemo<AuthState>(() => ({
    user: DEMO_STUDENT,
    mustChangePassword: false,
    loading: false,
    signIn: refused,
    signUp: refused,
    changePassword: refused,
    signOut: async () => exitDemo()
  }), []);

  const reset = () => {
    startDemoWorkspace();
    setEnded(false);
    setGeneration((value) => value + 1);
  };

  const exitDemo = () => {
    endDemoWorkspace();
    navigate('/', { replace: true });
  };

  return (
    <AuthContext.Provider value={auth}>
      <PathBaseContext.Provider value="/demo">
        <div className="demo-frame">
          <DemoBar onReset={reset} onExit={exitDemo} />
          {ended ? (
            <section className="demo-ended" aria-labelledby="demo-ended-title">
              <h1 id="demo-ended-title">This demo session has ended</h1>
              <p>Demo sessions last 30 minutes. Start a new one to explore again.</p>
              <button type="button" className="nb-btn nb-btn-yellow" onClick={reset}>Start a new demo</button>
            </section>
          ) : (
            <div key={generation} className="demo-body">{children}</div>
          )}
        </div>
      </PathBaseContext.Provider>
    </AuthContext.Provider>
  );
}

interface DemoBarProps {
  onReset: () => void;
  onExit: () => void;
}

function DemoBar({ onReset, onExit }: DemoBarProps) {
  return (
    <div className="demo-bar" role="region" aria-label="Demo controls">
      <span className="demo-bar-label">Demo Mode — Simulated Data</span>
      <nav className="demo-bar-actions" aria-label="Demo actions">
        <Link to="/demo">Switch demo role</Link>
        <button type="button" onClick={onReset}>Reset demo</button>
        <button type="button" onClick={onExit}>Exit demo</button>
        <Link to="/choose-role">Sign in or sign up</Link>
      </nav>
    </div>
  );
}
