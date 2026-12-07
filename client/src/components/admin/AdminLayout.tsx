import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { INCIDENT_LABELS, formatKolkataDateTime, type IncidentType } from '@campusbus/shared';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { useLiveBuses } from '../../lib/live';
import { BusLogo } from '../student/Icons';
import { AdminIcon, type AdminIconName } from './AdminIcons';
import { AdminPortrait, SidebarFoliage } from './AdminArt';
import { AdminLiveContext, type AdminLive } from './adminContext';
import '../../styles/admin.css';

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
  const location = useLocation();
  const live = useLiveBuses({ kind: 'fleet' });

  const liveValue: AdminLive = useMemo(
    () => ({ buses: live.buses, connected: live.connected, loaded: live.loaded, error: live.error, statusOf: live.statusOf, nowMs: live.nowMs }),
    // statusOf is recreated each render; the tick (nowMs) already drives freshness updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live.buses, live.connected, live.loaded, live.error, live.nowMs]
  );

  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [incidents, setIncidents] = useState<{ total: number; items: OpenIncident[] } | null>(null);
  const [incidentsFailed, setIncidentsFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);

  // Close the drawer and menus whenever the destination changes.
  useEffect(() => {
    setNavOpen(false);
    setMenuOpen(false);
    setBellOpen(false);
  }, [location.pathname]);

  // Unread notifications are the open incidents. Nothing else in the product has a read state.
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await api<{ total: number; items: OpenIncident[] }>('GET', '/api/admin/incidents?status=open&limit=5');
        if (active) { setIncidents(result); setIncidentsFailed(false); }
      } catch {
        if (active) setIncidentsFailed(true);
      } finally {
        if (active) timer = setTimeout(() => void load(), 15_000);
      }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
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
        <a className="admin-skip" href="#admin-main">Skip to main content</a>

        <header className="admin-header">
          <div className="admin-header-left">
            <button
              className="admin-icon-btn admin-menu-btn"
              type="button"
              aria-expanded={navOpen}
              aria-controls="admin-sidebar"
              onClick={() => setNavOpen((v) => !v)}
            >
              <AdminIcon name={navOpen ? 'close' : 'menu'} />
              <span className="sr-only">{navOpen ? 'Close navigation' : 'Open navigation'}</span>
            </button>
            <Link to="/admin" className="admin-brand" aria-label="CampusBus administrator home">
              <BusLogo size={36} />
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
                  {incidentsFailed && <p className="admin-muted" role="status">{incidents ? 'Showing the last available incidents.' : 'Open incidents are temporarily unavailable.'}</p>}
                  {incidents === null && !incidentsFailed && <p className="admin-muted">Loading…</p>}
                  {!incidentsFailed && incidents && incidents.items.length === 0 && <p className="admin-muted">No open incidents.</p>}
                  {incidents && incidents.items.length > 0 && (
                    <ul className="admin-popover-list">
                      {incidents.items.map((i) => (
                        <li key={i.id}>
                          <Link to="/admin/alerts">
                            <strong>{INCIDENT_LABELS[i.type]}</strong> · {i.busCode}
                            <span className="admin-muted"> · {formatKolkataDateTime(i.createdAt)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link className="admin-popover-foot" to="/admin/alerts">View all incidents</Link>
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
                  <Link to="/admin/settings">Account settings</Link>
                  <Link to="/account/password">Change password</Link>
                  <button type="button" onClick={onSignOut} disabled={signingOut}>
                    {signingOut ? 'Signing out…' : 'Sign out'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {signOutError && <p className="admin-notice admin-notice-error admin-top-notice" role="alert">{signOutError}</p>}

        <div className="admin-body">
          <aside className="admin-sidebar" id="admin-sidebar" ref={navRef} aria-label="Administrator sidebar">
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
                    <NavLink to={item.to} end={item.end} className={({ isActive }) => `admin-nav-link${isActive ? ' is-active' : ''}`}>
                      <AdminIcon name={item.icon} />
                      <span>{item.label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
            <button className="admin-logout" type="button" onClick={onSignOut} disabled={signingOut}>
              <AdminIcon name="logout" />
              <span>{signingOut ? 'Signing out…' : 'Logout'}</span>
            </button>
            <SidebarFoliage className="admin-foliage" />
          </aside>

          {navOpen && <button className="admin-scrim" type="button" tabIndex={-1} aria-label="Close navigation" onClick={() => setNavOpen(false)} />}

          <main id="admin-main" className="admin-main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
      </div>
    </AdminLiveContext.Provider>
  );
}
