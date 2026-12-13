import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { INCIDENT_LABELS, formatKolkataDateTime, type IncidentType } from '@campusbus/shared';
import { useAuth } from '../../lib/auth';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { api } from '../../lib/api';
import { useLiveBuses } from '../../lib/live';
import { CampusBusLogo } from '../brand/CampusBusLogo';
import { AdminIcon, type AdminIconName } from './AdminIcons';
import { AdminPortrait, SidebarFoliage } from './AdminArt';
import { AdminLiveContext, type AdminLive } from './adminContext';
import '../../styles/admin.css';
import '../../demo/adminDesk.css';

interface NavEntry {
  to: string;
  label: string;
  icon: AdminIconName;
  end?: boolean;
}

/** The ten sidebar destinations in the order of the reference design. Logout is rendered separately. */
export const ADMIN_NAV: NavEntry[] = [
  { to: '/admin', label: 'Dashboard', icon: 'dashboard', end: true },
  { to: '/admin/buses', label: 'Fleet (Buses)', icon: 'bus' },
  { to: '/admin/routes', label: 'Routes & Stops', icon: 'route' },
  { to: '/admin/drivers', label: 'Drivers', icon: 'driver' },
  { to: '/admin/trips', label: 'Trip Management', icon: 'trip' },
  { to: '/admin/chat-reports', label: 'Chat reports', icon: 'megaphone' },
  { to: '/admin/announcements', label: 'Announcements', icon: 'megaphone' },
  { to: '/admin/users', label: 'Users', icon: 'users' },
  { to: '/admin/reports', label: 'Reports & Analytics', icon: 'chart' },
  { to: '/admin/settings', label: 'Settings', icon: 'settings' }
];

interface OpenIncident {
  id: number;
  type: IncidentType;
  busCode: string;
  createdAt: string;
}

/**
 * The administrator frame: header, sidebar and the page outlet. It opens the one live fleet
 * subscription for the whole area, so pages share it instead of each opening a socket.
 */
export function AdminLayout() {
  const { user, signOut } = useAuth();
  const path = usePath();
  const demo = useIsDemo();
  const navigate = useNavigate();
  const location = useLocation();
  const live = useLiveBuses({ kind: 'fleet' });

  const liveValue: AdminLive = useMemo(
    () => ({ buses: live.buses, connected: live.connected, transportConnected: live.transportConnected, loaded: live.loaded, error: live.error, statusOf: live.statusOf, nowMs: live.nowMs }),
    // statusOf is recreated each render; the tick (nowMs) already drives freshness updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live.buses, live.connected, live.transportConnected, live.loaded, live.error, live.nowMs]
  );

  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [incidents, setIncidents] = useState<{ total: number; items: OpenIncident[] } | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const navWasOpen = useRef(false);

  // The drawer is modal on small screens: focus moves into it on open and returns to the menu button on close.
  useEffect(() => {
    if (navOpen) {
      navRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus();
    } else if (navWasOpen.current) {
      const active = document.activeElement;
      if (!active || active === document.body || navRef.current?.contains(active)) {
        menuButtonRef.current?.focus();
      }
    }
    navWasOpen.current = navOpen;
  }, [navOpen]);

  // While the drawer is open the page behind it does not scroll, and Tab cannot leave it.
  useEffect(() => {
    if (!navOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const trapTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !navRef.current) return;
      const items = Array.from(navRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (document.activeElement === first || !navRef.current.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !navRef.current.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', trapTab);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', trapTab);
    };
  }, [navOpen]);

  // Close the drawer and menus whenever the destination changes.
  useEffect(() => {
    setNavOpen(false);
    setMenuOpen(false);
    setBellOpen(false);
  }, [location.pathname]);

  // Unread notifications are the open incidents. Nothing else in the product has a read state.
  useEffect(() => {
    let active = true;
    const load = () =>
      api<{ total: number; items: OpenIncident[] }>('GET', '/api/admin/incidents?status=open&limit=5')
        .then((r) => active && setIncidents(r))
        .catch(() => undefined);
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  // Escape closes whichever menu is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNavOpen(false);
        setMenuOpen(false);
        setBellOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onSignOut = async () => {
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
  };

  const openCount = incidents?.total ?? 0;
  const displayName = user?.fullName?.trim() || 'Administrator';
  const username = user?.email ?? '';

  return (
    <AdminLiveContext.Provider value={liveValue}>
      <div className={`admin-app${navOpen ? ' admin-app-nav-open' : ''}`}>

        <header className="admin-header">
          <div className="admin-header-left">
            <button
              ref={menuButtonRef}
              className="admin-icon-btn admin-menu-btn"
              type="button"
              aria-expanded={navOpen}
              aria-controls="admin-sidebar"
              onClick={() => setNavOpen((v) => !v)}
            >
              <AdminIcon name={navOpen ? 'close' : 'menu'} />
              <span className="sr-only">{navOpen ? 'Close navigation' : 'Open navigation'}</span>
            </button>
            <Link to={path('/admin')} className="admin-brand" aria-label="CampusBus administrator home">
              <CampusBusLogo size={36} />
              <span className="admin-wordmark">CampusBus</span>
            </Link>
            <span className="admin-header-sep" aria-hidden="true" />
            <span className="admin-header-tag">Admin Dashboard</span>
          </div>

          <div className="admin-header-right">
            <div className="admin-popover-anchor">
              <button
                className="admin-icon-btn admin-bell"
                type="button"
                aria-haspopup="true"
                aria-expanded={bellOpen}
                aria-controls="admin-notifications"
                onClick={() => {
                  setBellOpen((v) => !v);
                  setMenuOpen(false);
                }}
              >
                <AdminIcon name="bell" />
                <span className="sr-only">Notifications</span>
                {openCount > 0 && <span className="admin-badge-count" aria-label={`${openCount} open incidents`}>{openCount > 99 ? '99+' : openCount}</span>}
              </button>
              {bellOpen && (
                <div className="admin-popover" id="admin-notifications" role="region" aria-label="Open incidents">
                  <h2 className="admin-popover-title">Open incidents</h2>
                  {incidents === null && <p className="admin-muted">Loading…</p>}
                  {incidents && incidents.items.length === 0 && <p className="admin-muted">No open incidents.</p>}
                  {incidents && incidents.items.length > 0 && (
                    <ul className="admin-popover-list">
                      {incidents.items.map((i) => (
                        <li key={i.id}>
                          <Link to={path('/admin/alerts')}>
                            <strong>{INCIDENT_LABELS[i.type]}</strong> · {i.busCode}
                            <span className="admin-muted"> · {formatKolkataDateTime(i.createdAt)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link className="admin-popover-foot" to={path('/admin/alerts')}>View all incidents</Link>
                </div>
              )}
            </div>

            <span className="admin-header-sep" aria-hidden="true" />

            <div className="admin-popover-anchor">
              <button
                className="admin-profile"
                type="button"
                aria-haspopup="true"
                aria-expanded={menuOpen}
                aria-controls="admin-profile-menu"
                onClick={() => {
                  setMenuOpen((v) => !v);
                  setBellOpen(false);
                }}
              >
                <span className="admin-avatar" aria-hidden="true"><AdminPortrait size={40} /></span>
                <span className="admin-profile-text">
                  <span className="admin-profile-name">{displayName}</span>
                  <span className="admin-profile-user">{username}</span>
                </span>
                <AdminIcon name="chevron" size={18} />
              </button>
              {menuOpen && (
                <div className="admin-popover admin-profile-menu" id="admin-profile-menu" role="region" aria-label="Account">
                  <Link to={path('/admin/settings')}>Account settings</Link>
                  {!demo && <Link to="/account/password">Change password</Link>}
                  <button type="button" onClick={onSignOut} disabled={signingOut}>
                    {signingOut ? 'Signing out…' : demo ? 'Exit demo' : 'Sign out'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {signOutError && <p className="admin-notice admin-notice-error admin-top-notice" role="alert">{signOutError}</p>}

        <div className="admin-body">
          <aside className="admin-sidebar" id="admin-sidebar" ref={navRef} aria-label="Administrator sidebar">
            <div className="admin-sidebar-sticky">
            <div className="admin-sidebar-top">
              <div className="admin-sidebar-portrait">
                <AdminPortrait size={132} />
                <span className="admin-role-tag">ADMIN</span>
              </div>
            </div>
            <nav aria-label="Administrator navigation">
              <ul className="admin-nav">
                {ADMIN_NAV.map((item) => (
                  <li key={item.to}>
                    <NavLink to={path(item.to)} end={item.end} className={({ isActive }) => `admin-nav-link${isActive ? ' is-active' : ''}`}>
                      <AdminIcon name={item.icon} />
                      <span>{item.label}</span>
                    </NavLink>
                  </li>
                ))}
                {demo && (
                  <li>
                    <NavLink to={path('/admin/alerts')} className={({ isActive }) => `admin-nav-link${isActive ? ' is-active' : ''}`}>
                      <AdminIcon name="alert" />
                      <span>Incidents{openCount > 0 ? ` (${openCount})` : ''}</span>
                    </NavLink>
                  </li>
                )}
              </ul>
            </nav>
            <button className="admin-logout" type="button" onClick={onSignOut} disabled={signingOut}>
              <AdminIcon name="logout" />
              <span>{signingOut ? 'Signing out…' : demo ? 'Exit demo' : 'Logout'}</span>
            </button>
            <SidebarFoliage className="admin-foliage" />
            </div>
          </aside>

          {navOpen && <button className="admin-scrim" type="button" tabIndex={-1} aria-label="Close navigation" onClick={() => setNavOpen(false)} />}

          <main id="main" className="admin-main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
      </div>
    </AdminLiveContext.Provider>
  );
}
