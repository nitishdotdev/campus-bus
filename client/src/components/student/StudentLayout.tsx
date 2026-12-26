import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { RouteCache } from '../../lib/live';
import { api } from '../../lib/api';
import { pushDialog } from '../../lib/dialogStack';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useAnnouncements, useReadAnnouncements, useRoutes, type AnnouncementDto, type RouteDto } from '../../lib/studentData';
import { Wordmark } from '../landing/Wordmark';
import { CampusBusLogo } from '../brand/CampusBusLogo';
import studentIllustration from '../../assets/student/student-illustration.png';
import { applyTheme, currentTheme } from '../../lib/theme';
import { ThemeToggle } from '../auth/AuthLayout';
import { Icon, type IconName } from './Icons';
import './student.css';
import './mobileNav.css';
import './studentExperience.css';
import { useIsDemo, usePath } from '../../lib/rolePath';

interface StudentData {
  theme: 'light' | 'dark';
  chooseTheme: typeof applyTheme;
  recentSearches: string[];
  rememberSearch: (query: string) => void;
  clearSearches: () => void;
  cachedAt: number | null;
  routeCache?: RouteCache;
  routes: RouteDto[] | null;
  routesError: string | null;
  savedRoutes: number[] | null;
  savedRoutesError: string | null;
  savingRoute: number | null;
  toggleSavedRoute: (routeId: number) => Promise<void>;
  announcements: AnnouncementDto[] | null;
  announcementsError: string | null;
  unreadCount: number;
  isRead: (id: number) => boolean;
  markRead: (ids: number[]) => void;
}

const StudentContext = createContext<StudentData | null>(null);

export function useStudent(): StudentData {
  const value = useContext(StudentContext);
  if (!value) throw new Error('useStudent must be used inside StudentRoot.');
  return value;
}

export { THEME_KEY, applyTheme, currentTheme } from '../../lib/theme';

const NAV: { to: string; label: string; icon: IconName; end?: boolean; badge?: 'unread' }[] = [
  { to: '/student', label: 'Dashboard', icon: 'home', end: true },
  { to: '/student/buses', label: 'Available Buses', icon: 'bus' },
  { to: '/student/routes', label: 'Saved Routes', icon: 'route' },
  { to: '/student/chat', label: 'Bus Chat', icon: 'chat' },
  { to: '/student/schedules', label: 'Schedules', icon: 'calendar' },
  { to: '/student/announcements', label: 'Announcements', icon: 'megaphone', badge: 'unread' },
  { to: '/student/settings', label: 'Settings', icon: 'gear' }
];

/**
 * Student route wrapper: loads shared data once (routes, announcements) and renders the
 * neubrutalist dashboard shell around the active student page.
 */
export function StudentRoot() {
  const { user } = useAuth();
  return <StudentSession key={user?.id} />;
}

function StudentSession() {
  const { user } = useAuth();
  const demo = useIsDemo();
  const routes = useRoutes();
  // Keep private journeys in this signed-in session only, never in the service worker or disk storage.
  const [routeCache] = useState<RouteCache>(() => new Map());
  const [recentSearches, setRecent] = useState<string[]>([]);
  const rememberSearch = useCallback((raw: string) => {
    const query = raw.trim();
    if (demo || !query || query.length > 80) return;
    setRecent(previous => [query, ...previous.filter(item => item.toLowerCase() !== query.toLowerCase())].slice(0, 4));
  }, [demo]);
  const clearSearches = useCallback(() => setRecent([]), []);
  useEffect(() => {
    for (const id of routeCache.keys()) {
      if (!routes.routes?.some(route => route.id === id)) routeCache.delete(id);
    }
  }, [routes.routes, routeCache]);
  useEffect(() => {
    // Load the timetable view while online so navigation still works when the signal drops.
    if (demo || !routes.routes || routes.cachedAt !== null) return;
    void import('../../pages/student/Schedules').catch(() => { /* Retry on the next catalog refresh. */ });
  }, [demo, routes.routes, routes.cachedAt]);
  const saved = useApiData<{ routeIds: number[] }>('/api/saved-routes');
  const { data: savedData, setData: setSavedData } = saved;
  const [savingRoute, setSavingRoute] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const toggleSavedRoute = useCallback(async (routeId: number) => {
    if (!savedData || savingRef.current) return;
    savingRef.current = true;
    setSavingRoute(routeId);
    setSaveError(null);
    const isSaved = savedData.routeIds.includes(routeId);
    try {
      await api(isSaved ? 'DELETE' : 'PUT', `/api/saved-routes/${routeId}`);
      setSavedData({ routeIds: isSaved ? savedData.routeIds.filter((id) => id !== routeId) : [routeId, ...savedData.routeIds] });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not update saved routes.');
    } finally {
      savingRef.current = false;
      setSavingRoute(null);
    }
  }, [savedData, setSavedData]);
  const announcements = useAnnouncements();
  const reads = useReadAnnouncements(user?.id);
  const items = announcements.items;
  const unreadCount = useMemo(() => (items ?? []).filter((a) => !reads.readIds.has(a.id)).length, [items, reads.readIds]);

  const [theme, setTheme] = useState(currentTheme);
  const chooseTheme = useCallback((next: 'light' | 'dark') => {
    applyTheme(next);
    setTheme(next);
  }, []);

  const value: StudentData = useMemo(
    () => ({
      theme, chooseTheme, recentSearches, rememberSearch, clearSearches,
      cachedAt: routes.cachedAt,
      routeCache: demo ? undefined : routeCache,
      routes: routes.routes,
      routesError: routes.error,
      savedRoutes: savedData?.routeIds ?? null,
      savedRoutesError: saveError ?? saved.error,
      savingRoute,
      toggleSavedRoute,
      announcements: items,
      announcementsError: announcements.error ?? reads.readError,
      unreadCount,
      isRead: (id: number) => reads.readIds.has(id),
      markRead: reads.markRead
    }),
    [theme, chooseTheme, recentSearches, rememberSearch, clearSearches, routes.cachedAt, routeCache, demo, routes.routes, routes.error, savedData, saveError, saved.error, savingRoute, toggleSavedRoute, items, announcements.error, reads.readError, unreadCount, reads.readIds, reads.markRead]
  );

  return (
    <StudentContext.Provider value={value}>
      <StudentShell unreadCount={unreadCount} />
    </StudentContext.Provider>
  );
}

function StudentThemeToggle() {
  const { theme, chooseTheme } = useStudent();
  const dark = theme === 'dark';
  return <button type="button" className="cb-theme" aria-label="Dark theme" aria-pressed={dark}
    onClick={() => chooseTheme(dark ? 'light' : 'dark')}>
    <Icon name={dark ? 'sun' : 'moon'} />
  </button>;
}

function StudentShell({ unreadCount }: { unreadCount: number }) {
  const p = usePath();
  const isDemo = useIsDemo();
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const location = useLocation();
  useEffect(() => { setMenuOpen(false); setProfileOpen(false); }, [location.key]);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1025px)');
    const resize = () => { if (desktop.matches) setMenuOpen(false); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const panel = sidebar.current;
    if (!panel) return;
    const release = pushDialog({ backdrop: panel, panel, close: () => setMenuOpen(false) });
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (panel.contains(event.target) || menuTrigger.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      release();
    };
  }, [menuOpen]);
  const profileButton = useRef<HTMLButtonElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  // Close the profile menu on outside click or Escape.
  useEffect(() => {
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setProfileOpen(false); profileButton.current?.focus(); }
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

  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const firstName = user?.fullName.split(' ')[0] ?? 'Student';

  return (
    <div className={isDemo ? "nb student-shell" : "nb student-shell rider"}>
      <header className="nb-header">
        <Link to={p('/student')} className="nb-brand" aria-label="CampusBus home">
          <CampusBusLogo size={34} />
          <span className="nb-wordmark"><Wordmark /></span>
        </Link>
        <span className="nb-divider" aria-hidden="true" />
        <span className="nb-header-label">Student</span>
        <div className="nb-header-end">
          <Link to={p('/student/announcements')} className="nb-bell" aria-label={`Announcements, ${unreadCount} unread`}>
            <Icon name="bell" />
            {unreadCount > 0 && <span className="nb-count" aria-hidden="true">{unreadCount}</span>}
          </Link>
          <span className="nb-theme-desktop">{isDemo ? <ThemeToggle /> : <StudentThemeToggle />}</span>
          <div className="nb-profile" ref={profileRef}>
            <button
              type="button"
              className="nb-profile-btn" ref={profileButton}
              aria-expanded={profileOpen}
              aria-controls="nb-profile-menu"
              onClick={() => setProfileOpen((o) => !o)}
            >
              <img className="nb-avatar" alt="" src={studentIllustration} />
              <span className="nb-profile-text">
                <span className="nb-profile-role">Student</span>
                <span className="nb-profile-name" title={user?.email}>{firstName}</span>
              </span>
              <span className="nb-chevron" aria-hidden="true">▾</span>
            </button>
            {profileOpen && (
              <div id="nb-profile-menu" className="nb-profile-menu">
                <p className="nb-menu-who">
                  <strong>{user?.fullName}</strong>
                  <span className="nb-muted">{user?.email}</span>
                </p>
                <Link to={p('/student/settings')} onClick={() => setProfileOpen(false)}>Account settings</Link>
                {!isDemo && <Link to="/account/password" onClick={() => setProfileOpen(false)}>Change password</Link>}
                <button type="button" onClick={doSignOut} disabled={signingOut}>
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            )}
          </div>
        <button
          ref={menuTrigger}
          type="button"
          className="nb-menu-toggle"
          aria-expanded={menuOpen}
          aria-controls="nb-sidebar"
          onClick={() => setMenuOpen((o) => !o)}
        >
          <Icon name={menuOpen ? 'close' : 'menu'} size={20} />
          <span>{menuOpen ? 'Close menu' : 'Menu'}</span>
        </button>

        </div>
      </header>

      <div className="nb-body">
        <aside id="nb-sidebar" ref={sidebar} tabIndex={-1} className={`nb-sidebar${menuOpen ? ' open' : ''}`} aria-label="Student navigation">
          <div className="nb-sidebar-sticky">
          <div className="nb-sidebar-top">
            <img className="nb-sidebar-portrait" alt="" src={studentIllustration} />
            <div className="nb-pass-name">
              <span>Student pass</span>
              <strong>{user?.fullName}</strong>
            </div>
          </div>
          <nav aria-label="Primary">
            <ul className="nb-nav">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink
                    title={item.label}
                    to={p(item.to)}
                    end={item.end}
                    className={({ isActive }) => `nb-navlink${isActive ? ' active' : ''}`}
                    onClick={() => setMenuOpen(false)}
                  >
                    <Icon name={item.icon} />
                    <span className="nb-navlabel">{item.label}</span>
                    {item.badge === 'unread' && unreadCount > 0 && (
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
          {!online && <p className="nb-alert nb-alert-error" role="status">Offline · Saved information may be out of date.</p>}
          <Outlet />
        </main>
      </div>
    </div>
  );
}
