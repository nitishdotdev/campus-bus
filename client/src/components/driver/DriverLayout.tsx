import { useIsDemo, usePath } from '../../lib/rolePath';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DEFAULT_THRESHOLDS, type FreshnessThresholds, type TelemetrySource } from '@campusbus/shared';
import { useAuth } from '../../lib/auth';
import { pushDialog } from '../../lib/dialogStack';
import { readSignal, releaseReadSignal } from '../../lib/requestTimeout';
import { ApiError, api } from '../../lib/api';
import { ASSIGNMENT_CHANGED_EVENT, useAssignmentEvents, useLiveBuses } from '../../lib/live';
import { useDriverTelemetry, type TelemetryState } from '../../lib/driverTelemetry';
import { useDriverNotifications, type DriverNotifications } from '../../lib/driverNotifications';
import { useApiData } from '../../lib/useApiData';
import { useAnnouncements, useReadAnnouncements, type AnnouncementDto, type RouteDto, type RouteStop } from '../../lib/studentData';
import { applyTheme, currentTheme } from '../../lib/theme';
import { Wordmark } from '../landing/Wordmark';
import { CampusBusLogo } from '../brand/CampusBusLogo';
import { Icon, type IconName } from '../student/Icons';
import '../student/student.css';
import './driver.css';
import { DriverPortrait } from './DriverPortrait';
import { DriverDialogs } from './DriverDialogs';

export type DialogKind = 'end' | 'issue';

export interface ActiveTrip {
  id: number;
  source: TelemetrySource;
  lastSeq: number | null;
  nextStopIndex: number;
  startedAt: string;
}

export interface DriverAssignmentData {
  assignment: { id: number; acknowledgedAt: string | null; busId: number; busCode: string; registrationNumber?: string | null; routeId: number; routeCode: string; routeName: string } | null;
  bus: { capacity: number; status: string } | null;
  route: RouteDto | null;
  activeTrip: ActiveTrip | null;
  telemetryIntervalMs: number;
}

export type LiveRoute = ReturnType<typeof useLiveBuses>;

export interface DriverData {
  data: DriverAssignmentData | null;
  loading: boolean;
  /** True after several seconds without an answer. The server may be waking up. Advisory only. */
  slow: boolean;
  loadError: string | null;
  reload: () => void;
  trip: ActiveTrip | null;
  busy: boolean;
  message: string | null;
  setMessage: (m: string | null) => void;
  startTrip: (source: TelemetrySource, scheduleId?: number) => Promise<void>;
  endTrip: () => Promise<boolean>;
  telemetry: TelemetryState;
  stops: RouteStop[];
  simulationAllowed: boolean;
  announcements: AnnouncementDto[] | null;
  announcementsError: string | null;
  unreadCount: number;
  notifications: DriverNotifications;
  isRead: (id: number) => boolean;
  markRead: (ids: number[]) => void;
  openDialog: (kind: DialogKind) => void;
  displayName: string;
}

const DriverContext = createContext<DriverData | null>(null);
const LiveContext = createContext<LiveRoute | null | undefined>(undefined);
const EMPTY_STOPS: RouteStop[] = [];

export function useDriver(): DriverData {
  const value = useContext(DriverContext);
  if (!value) throw new Error('useDriver must be used inside DriverRoot.');
  return value;
}

/** Live state for the driver's own route, or null when no bus is assigned. */
export function useLiveRoute(): LiveRoute | null {
  const value = useContext(LiveContext);
  if (value === undefined) throw new Error('useLiveRoute must be used inside DriverRoot.');
  return value;
}

const NAV: { to: string; label: string; icon: IconName; end?: boolean; badge?: boolean }[] = [
  { to: '/driver', label: 'Dashboard', icon: 'home', end: true },
  { to: '/driver/bus', label: 'My Bus', icon: 'bus' },
  { to: '/driver/live-location', label: 'Live Location', icon: 'pin' },
  { to: '/driver/announcements', label: 'Announcements', icon: 'megaphone', badge: true },
  { to: '/driver/history', label: 'Trip History', icon: 'clock' },
  { to: '/driver/settings', label: 'Settings', icon: 'gear' }
];

/** Loads the route's live bus state only when a bus is assigned. */
function LiveRouteProvider({ routeId, children }: { routeId: number | null; children: ReactNode }) {
  const live = useLiveBuses(routeId === null ? null : { kind: 'route', routeId });
  return <LiveContext.Provider value={routeId === null ? null : live}>{children}</LiveContext.Provider>;
}

/**
 * Driver route wrapper. It owns the state shared by every driver page: the assignment, the
 * active trip, the single GPS watcher and sender, and the announcement read state. Pages
 * read it through useDriver(), so moving between pages never starts a second watcher.
 */
export function DriverRoot() {
  const demo = useIsDemo();
  const { user } = useAuth();
  // Keeps the socket open even without a bus, so an assignment made while this page is open still arrives.
  useAssignmentEvents();
  const assignment = useApiData<DriverAssignmentData>('/api/driver/assignment');
  const config = useApiData<{ simulatedGpsAllowed: boolean; thresholds?: FreshnessThresholds }>('/api/config');
  const { invalidate, reconcile, setData } = assignment;
  // A released or new assignment changes what this driver may do. Refetch right away, so an
  // empty result clears the trip and the GPS watcher stops sending.
  useEffect(() => {
    window.addEventListener(ASSIGNMENT_CHANGED_EVENT, invalidate);
    return () => window.removeEventListener(ASSIGNMENT_CHANGED_EVENT, invalidate);
  }, [invalidate]);
  // A terminal server event invalidates the current snapshot *before* any
  // refresh completes. This also rejects a late start-trip response or GET.
  useEffect(() => {
    if (demo) return;
    const revoke = () => {
      setData(null);
      reconcile();
    };
    window.addEventListener('campusbus:driver-revoked', revoke);
    return () => window.removeEventListener('campusbus:driver-revoked', revoke);
  }, [demo, reconcile, setData]);
  const [message, setMessage] = useState<string | null>(null);
  const operation = useRef(false);
  const [busy, setBusy] = useState(false);
  // Set while the driver is ending a trip, so a telemetry send that is still in flight cannot replace "Trip ended" with a "server closed" message.
  const endingByDriverRef = useRef(false);
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const reads = useReadAnnouncements(user?.id);
  const announcements = useAnnouncements();
  const notifications = useDriverNotifications();

  const aData = assignment.data;
  // Keep one active trip in the assignment snapshot. Mutation receipts patch only
  // the assignment/trip they apply to and supersede GETs begun before the write.
  const trip = aData?.activeTrip ?? null;
  const clearTrip = useCallback((id: number) => {
    setData(previous => previous?.activeTrip?.id === id ? { ...previous, activeTrip: null } : previous);
    reconcile();
  }, [reconcile, setData]);

  // Stops are memoised by content, so a refreshed route with the same stops keeps the GPS watcher.
  const route = aData?.route ?? null;
  const stopsKey = useMemo(() => JSON.stringify(route?.stops), [route]);
  const stops = useMemo(() => route?.stops ?? EMPTY_STOPS, [stopsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const onTripEnded = useCallback((reason: 'assignment' | 'trip', tripId: number) => {
    if (trip?.id !== tripId) return;
    clearTrip(tripId);
    if (reason === 'trip' && endingByDriverRef.current) return;
    setMessage(
      reason === 'assignment'
        ? 'Your bus assignment changed, so location sharing has stopped. Check your assignment before starting a trip.'
        : 'The server closed this trip. Start a new trip to share location.'
    );
  }, [clearTrip, trip]);

  const getGpsSequence = useCallback(async (tripId: number, leaseSignal: AbortSignal): Promise<number | null> => {
    const signal = readSignal(leaseSignal, 8000);
    try {
      const result = await api<DriverAssignmentData>('GET', '/api/driver/assignment', undefined, signal);
      if (leaseSignal.aborted) return null;
      if (result.activeTrip?.id === tripId) return result.activeTrip.lastSeq ?? 0;
      // A later failed refresh must not leave a closed trip on screen.
      // clearTrip also invalidates any older assignment read still in flight.
      clearTrip(tripId);
      return null;
    } catch (err) {
      if (leaseSignal.aborted) return null;
      if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
        clearTrip(tripId);
        return null;
      }
      // The normal telemetry ordering and bounded recovery remain available
      // after transient read failures; an old position cannot be sent.
      return 0;
    } finally {
      releaseReadSignal(signal);
    }
  }, [clearTrip]);
  const telemetry = useDriverTelemetry({
    trip,
    stops,
    intervalMs: aData?.telemetryIntervalMs ?? 5000,
    poorAccuracyM: config.data?.thresholds?.poorAccuracyM ?? DEFAULT_THRESHOLDS.poorAccuracyM,
    refreshAssignment: invalidate,
    getGpsSequence,
    onTripEnded
  });

  const startTrip = useCallback(
    async (source: TelemetrySource, scheduleId?: number) => {
      if (operation.current || trip || !aData?.assignment) return;
      if (!demo && !navigator.onLine) {
        setMessage('Reconnect before starting your trip.');
        return;
      }
      const assignmentId = aData.assignment.id;
      operation.current = true;
      setBusy(true);
      setMessage(null);
      endingByDriverRef.current = false;
      const signal = readSignal(undefined, 30_000);
      try {
        const r = await api<{ trip: ActiveTrip }>('POST', '/api/driver/trips', { source: demo ? 'simulated' : source, scheduleId, assignmentId }, signal);
        setData(previous => previous?.assignment?.id === assignmentId && !previous.activeTrip
          ? { ...previous, activeTrip: r.trip } : previous);
      } catch (err) {
        setMessage(err instanceof ApiError ? err.message : 'Could not start the trip.');
      } finally {
        releaseReadSignal(signal);
        reconcile();
        operation.current = false;
        setBusy(false);
      }
    },
    [demo, reconcile, setData, trip, aData]
  );

  const endTrip = useCallback(async () => {
    if (!trip || operation.current) return false;
    operation.current = true;
    setBusy(true);
    endingByDriverRef.current = true;
    const signal = readSignal(undefined, 30_000);
    try {
      await api('POST', `/api/driver/trips/${trip.id}/end`, {}, signal);
      clearTrip(trip.id);
      setMessage('Trip ended. Location sharing has stopped.');

      return true;
    } catch (err) {
      endingByDriverRef.current = false;
      reconcile();
      setMessage(err instanceof ApiError ? err.message : 'Could not end the trip. Try again.');
      return false;
    } finally {
      releaseReadSignal(signal);
      operation.current = false;
      setBusy(false);
    }
  }, [trip, clearTrip, reconcile]);

  const unreadCount = useMemo(
    () => (announcements.items ?? []).filter((a) => !reads.readIds.has(a.id)).length,
    [announcements.items, reads.readIds]
  );

  const value: DriverData = {
    data: aData,
    loading: assignment.loading,
    slow: assignment.slow,
    loadError: assignment.error,
    reload: invalidate,
    trip,
    busy,
    message,
    setMessage,
    startTrip,
    endTrip,
    telemetry,
    stops,
    simulationAllowed: Boolean(config.data?.simulatedGpsAllowed),
    announcements: announcements.items,
    announcementsError: announcements.error,
    unreadCount,
    notifications,
    isRead: (id: number) => reads.readIds.has(id),
    markRead: reads.markRead,
    openDialog: setDialog,
    displayName: user?.fullName ?? 'Driver'
  };

  const busRoute = aData?.assignment?.routeId ?? null;

  return (
    <DriverContext.Provider value={value}>
      {/* Keep the shell mounted as the driver's optional route subscription changes. */}
      <LiveRouteProvider routeId={busRoute}>
        <DriverShell unreadCount={unreadCount}>
          {dialog && <DriverDialogs key={aData?.assignment?.id ?? 'none'} kind={dialog} onClose={() => setDialog(null)} />}
        </DriverShell>
      </LiveRouteProvider>
    </DriverContext.Provider>
  );
}

function DriverShell({ unreadCount, children }: { unreadCount: number; children: ReactNode }) {
  const p = usePath();
  const isDemo = useIsDemo();
  const location = useLocation();
  useEffect(() => {
    if (!location.hash) {
      window.scrollTo(0, 0);
      document.getElementById('main')?.focus({ preventScroll: true });
    }
  }, [location]);
  const { user, signOut } = useAuth();
  const { message, setMessage, displayName, notifications, data } = useDriver();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => { setMenuOpen(false); setProfileOpen(false); }, [location.key]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1025px)');
    const resize = () => { if (desktop.matches) setMenuOpen(false); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const panel = sidebarRef.current;
    if (!panel) return;
    const release = pushDialog({ backdrop: panel, panel, close: () => setMenuOpen(false) });
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (panel.contains(event.target) || menuButtonRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      release();
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileOpen(false);
        profileButtonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [profileOpen]);

  const doSignOut = useCallback(async () => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
      navigate('/', { replace: true });
    } catch {
      setSignOutError('Sign-out failed. Check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  }, [navigate, signOut]);

  const firstName = displayName.split(' ')[0] ?? 'Driver';

  return (
    <div className="nb nb-driver">
      <header className="nb-header">
        <Link to={p('/driver')} className="nb-brand" aria-label="CampusBus driver home">
          <CampusBusLogo size={34} />
          <span className="nb-wordmark"><Wordmark /></span>
        </Link>
        <span className="nb-divider" aria-hidden="true" />
        <span className="nb-header-label">Driver</span>
        <div className="nb-header-end">
          <Link to={p('/driver#driver-notifications')} className="nb-bell" aria-label={`Assignment notifications, ${notifications.unreadCount} unread`}>
            <Icon name="route" />
            {notifications.unreadCount > 0 && <span className="nb-count" aria-hidden="true">{notifications.unreadCount}</span>}
          </Link>
          <Link to={p('/driver/announcements')} className="nb-bell" aria-label={`Announcements, ${unreadCount} unread`}>
            <Icon name="bell" />
            {unreadCount > 0 && <span className="nb-count" aria-hidden="true">{unreadCount}</span>}
          </Link>
          {!isDemo && <button type="button" className="cb-theme" aria-label="Toggle dark theme"
            onClick={() => applyTheme(currentTheme() === 'dark' ? 'light' : 'dark')}>
            <Icon name="sun" />
          </button>}
          <button
            ref={menuButtonRef}
            type="button"
            className="nb-menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="nb-driver-sidebar"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name={menuOpen ? 'close' : 'menu'} size={20} />
            <span>{menuOpen ? 'Close menu' : 'Menu'}</span>
          </button>
          <div className="nb-profile" ref={profileRef}>
            <button
              type="button"
              ref={profileButtonRef}
              className="nb-profile-btn"
              aria-expanded={profileOpen}
              aria-controls="nb-driver-profile-menu"
              onClick={() => setProfileOpen((o) => !o)}
            >
              <DriverPortrait className="nb-avatar" />
              <span className="nb-profile-text">
                <span className="nb-profile-role">Driver</span>
                <span className="nb-profile-name" title={user?.email}>{firstName}</span>
              </span>
              <span className="nb-chevron" aria-hidden="true">▾</span>
            </button>
            {profileOpen && (
              <div id="nb-driver-profile-menu" className="nb-profile-menu">
                <p className="nb-menu-who">
                  <strong>{user?.fullName}</strong>
                  <span className="nb-muted">{user?.email}</span>
                </p>
                <Link to={p('/driver/settings')} onClick={() => setProfileOpen(false)}>Account settings</Link>
                {!isDemo && <Link to="/account/password" onClick={() => setProfileOpen(false)}>Change password</Link>}
                <button type="button" onClick={doSignOut} disabled={signingOut}>
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {!menuOpen && <nav className="driver-dock" aria-label="Duty shortcuts">
        <NavLink to={p('/driver')} end><Icon name="home" />Duty</NavLink>
        <NavLink to={p('/driver/trips')}><Icon name="calendar" />Schedule</NavLink>
        <NavLink to={p('/driver/live-location')}><Icon name="navigate" />GPS</NavLink>
        <NavLink to={p('/driver/announcements')}><Icon name="bell" />News {unreadCount > 0 && <span>{unreadCount}<span className="sr-only"> unread</span></span>}</NavLink>
      </nav>}

      <div className="nb-body">
        <aside id="nb-driver-sidebar" ref={sidebarRef} tabIndex={-1} className={`nb-sidebar${menuOpen ? ' open' : ''}`} aria-label="Driver navigation">
          <div className="nb-sidebar-sticky">
          <div className="nb-sidebar-top">
            <DriverPortrait className="nb-sidebar-portrait" />
            <div className="driver-identity">
              <strong className="nb-driver-tag">{displayName}</strong>
              <span>Driver Account</span>
              <Link to={p('/driver/bus')}>
                <Icon name="bus" size={18} />
                <span>{data?.assignment?.busCode ?? 'View assignment'}</span>
              </Link>
            </div>
          </div>
          <nav aria-label="Primary">
            <ul className="nb-nav">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink to={p(item.to)} end={item.end} className={({ isActive }) => `nb-navlink${isActive ? ' active' : ''}`} onClick={() => setMenuOpen(false)}>
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                    {item.badge && unreadCount > 0 && (
                      <span className="nb-badge">
                        {unreadCount}
                        <span className="sr-only"> unread</span>
                      </span>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <button type="button" className="nb-logout" onClick={doSignOut} disabled={signingOut}>
            <Icon name="logout" />
            <span>{signingOut ? 'Signing out…' : isDemo ? 'Exit demo' : 'Logout'}</span>
          </button>
          {signOutError && <p className="nb-alert nb-alert-error" role="alert">{signOutError}</p>}

          </div>
        </aside>

        <main id="main" tabIndex={-1} className="nb-main">
          {message && (
            <p className="nb-alert nb-alert-info" role="status">
              {message}{' '}
              <button type="button" className="nb-link-btn" onClick={() => setMessage(null)}>Dismiss</button>
            </p>
          )}
          <Outlet />
        </main>
      </div>
      {children}
    </div>
  );
}
