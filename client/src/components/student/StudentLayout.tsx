import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { useAnnouncements, useReadAnnouncements, useRoutes, type AnnouncementDto, type RouteDto } from '../../lib/studentData';
import { ThemeToggle } from '../auth/AuthLayout';
import { BusLogo, Icon, StudentPortrait, type IconName } from './Icons';
import './student.css';

interface StudentData {
  routes: RouteDto[] | null;
  routesError: string | null;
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

export const THEME_KEY = 'campusbus-theme';

/** Sets the theme shared by every page, matching the ThemeToggle used on public pages. */
export function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // The theme stays active for this page session when storage is unavailable.
  }
}

export function currentTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

const NAV: { to: string; label: string; icon: IconName; end?: boolean; badge?: 'unread' }[] = [
  { to: '/student', label: 'Dashboard', icon: 'home', end: true },
  { to: '/student/buses', label: 'Available Buses', icon: 'bus' },
  { to: '/student/routes', label: 'Routes & Stops', icon: 'route' },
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
  const routes = useRoutes();
  const announcements = useAnnouncements();
  const reads = useReadAnnouncements(user?.id);
  const items = announcements.items;
  const unreadCount = useMemo(() => (items ?? []).filter((a) => !reads.readIds.has(a.id)).length, [items, reads.readIds]);

  const value: StudentData = useMemo(
    () => ({
      routes: routes.routes,
      routesError: routes.error,
      announcements: items,
      announcementsError: announcements.error,
      unreadCount,
      isRead: (id: number) => reads.readIds.has(id),
      markRead: reads.markRead
    }),
    [routes.routes, routes.error, items, announcements.error, unreadCount, reads.readIds, reads.markRead]
  );

  return (
    <StudentContext.Provider value={value}>
      <StudentShell unreadCount={unreadCount} />
    </StudentContext.Provider>
  );
}

function StudentShell({ unreadCount }: { unreadCount: number }) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  // Close the profile menu on outside click or Escape.
  useEffect(() => {
    if (!profileOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProfileOpen(false);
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

  const firstName = user?.fullName.split(' ')[0] ?? 'Student';

  return (
    <div className="nb">
      <header className="nb-header">
        <Link to="/student" className="nb-brand" aria-label="CampusBus home">
          <BusLogo />
          <span className="nb-wordmark">CampusBus</span>
        </Link>
        <span className="nb-divider" aria-hidden="true" />
        <span className="nb-header-label">Student Dashboard</span>
        <div className="nb-header-end">
          <Link to="/student/announcements" className="nb-bell" aria-label={`Announcements, ${unreadCount} unread`}>
            <Icon name="bell" />
            {unreadCount > 0 && <span className="nb-count" aria-hidden="true">{unreadCount}</span>}
          </Link>
          <ThemeToggle />
          <div className="nb-profile" ref={profileRef}>
            <button
              type="button"
              className="nb-profile-btn"
              aria-expanded={profileOpen}
              aria-controls="nb-profile-menu"
              onClick={() => setProfileOpen((o) => !o)}
            >
              <StudentPortrait className="nb-avatar" />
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
                <Link to="/student/settings" onClick={() => setProfileOpen(false)}>Account settings</Link>
                <Link to="/account/password" onClick={() => setProfileOpen(false)}>Change password</Link>
                <button type="button" onClick={doSignOut} disabled={signingOut}>
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="nb-body">
        <button
          type="button"
          className="nb-menu-toggle"
          aria-expanded={menuOpen}
          aria-controls="nb-sidebar"
          onClick={() => setMenuOpen((o) => !o)}
        >
          <Icon name={menuOpen ? 'close' : 'menu'} size={20} />
          <span>{menuOpen ? 'Close menu' : 'Menu'}</span>
        </button>

        <aside id="nb-sidebar" className={`nb-sidebar${menuOpen ? ' open' : ''}`} aria-label="Student navigation">
          <div className="nb-sidebar-top">
            <StudentPortrait className="nb-sidebar-portrait" />
            <span className="nb-student-tag">STUDENT</span>
          </div>
          <nav aria-label="Primary">
            <ul className="nb-nav">
              {NAV.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `nb-navlink${isActive ? ' active' : ''}`}
                    onClick={() => setMenuOpen(false)}
                  >
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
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
            <span>{signingOut ? 'Signing out…' : 'Logout'}</span>
          </button>
          {signOutError && <p className="nb-alert nb-alert-error" role="alert">{signOutError}</p>}
          <div className="nb-foliage" aria-hidden="true" />
        </aside>

        <main id="main" tabIndex={-1} className="nb-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Shared panel heading used across student pages. */
export function PageTitle({ children, id }: { children: ReactNode; id?: string }) {
  return <h1 id={id} className="nb-page-title">{children}</h1>;
}
