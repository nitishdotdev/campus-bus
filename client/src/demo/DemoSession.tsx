import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, setDemoTransport } from '../lib/api';
import { AuthContext, type AuthState, type SessionUser } from '../lib/auth';
import { registerDemoCleanup } from '../lib/demoLifecycle';
import { PathBaseContext } from '../lib/rolePath';
import { handleDemoRequest } from './adapter';
import { DEMO_VISITOR_DRIVER_NAME } from './fixtures';
import { endDemoWorkspace, ensureDemoWorkspace, isDemoExpired, startDemoWorkspace } from './store';
import './demo.css';

registerDemoCleanup(endDemoWorkspace);

// The visitor's demo session for one dashboard role. It supplies a synthetic signed-in user to the real
// dashboard, routes API calls to the in-memory demo transport, and shows the Demo Mode bar. The real
// session cookie, CSRF token and production sockets are never read or changed while this is mounted.

export type DemoRole = 'student' | 'driver' | 'admin';

const DEMO_USERS: Record<DemoRole, SessionUser> = {
  student: { id: 0, email: 'student@demo.example', fullName: 'Demo Student', role: 'student' },
  driver: { id: 0, email: 'driver@demo.example', fullName: DEMO_VISITOR_DRIVER_NAME, role: 'driver' },
  admin: { id: 0, email: 'admin@demo.example', fullName: 'Demo College Admin', role: 'admin' }
};

const EXPIRY_CHECK_MS = 15_000;

function refused(): never {
  throw new ApiError(403, 'DEMO_ONLY', 'Real sign-in is not available in the demo.');
}

interface DemoSessionProps {
  role: DemoRole;
  children: ReactNode;
}

export function DemoSession({ role, children }: DemoSessionProps) {
  const navigate = useNavigate();
  const frameRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [ended, setEnded] = useState(false);
  const [transportReady, setTransportReady] = useState(false);

  // Keeps a running workspace when the visitor moves between demo pages; starts one otherwise.
  useState(ensureDemoWorkspace);

  useEffect(() => {
    const check = () => setEnded(isDemoExpired());
    check();
    const timer = setInterval(check, EXPIRY_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  // Mount the dashboard only after installing its isolated transport.
  useLayoutEffect(() => {
    setDemoTransport(handleDemoRequest);
    setTransportReady(true);
    return () => setDemoTransport(null);
  }, []);

  // Dashboards have their own sticky headers. Use the actual height so they stay
  // below the demo controls when actions wrap or browser text size changes.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const bar = barRef.current;
    if (!frame || !bar) return;
    const update = () => frame.style.setProperty('--demo-bar-h', `${bar.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => observer.disconnect();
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

  const exitDemo = () => {
    endDemoWorkspace();
    navigate('/', { replace: true });
  };

  const auth = useMemo<AuthState>(() => ({
    user: DEMO_USERS[role],
    mustChangePassword: false,
    loading: false,
    signIn: refused,
    signUp: refused,
    changePassword: refused,
    signOut: async () => {
      endDemoWorkspace();
    }
  }), [role]);

  const reset = () => {
    startDemoWorkspace();
    setEnded(false);
    setGeneration((value) => value + 1);
  };

  return (
    <AuthContext.Provider value={auth}>
      <PathBaseContext.Provider value="/demo">
        <div className="demo-frame" ref={frameRef}>
          <DemoBar barRef={barRef} onReset={reset} onExit={exitDemo} />
          {ended ? (
            <section className="demo-ended" aria-labelledby="demo-ended-title">
              <h1 id="demo-ended-title">This demo session has ended</h1>
              <p>Demo sessions last 30 minutes. Start a new one to explore again.</p>
              <button type="button" className="nb-btn nb-btn-yellow" onClick={reset}>Start a new demo</button>
            </section>
          ) : (
            <div key={generation} className="demo-body">{transportReady && children}</div>
          )}
        </div>
      </PathBaseContext.Provider>
    </AuthContext.Provider>
  );
}

interface DemoBarProps {
  barRef: React.Ref<HTMLDivElement>;
  onReset: () => void;
  onExit: () => void;
}

function DemoBar({ barRef, onReset, onExit }: DemoBarProps) {
  return (
    <div className="demo-bar" ref={barRef} role="region" aria-label="Demo controls">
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
