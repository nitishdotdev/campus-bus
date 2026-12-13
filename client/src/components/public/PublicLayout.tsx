import { Wordmark } from '../landing/Wordmark';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { accountDestination, studentAuthPath, useAuth } from '../../lib/auth';
import { externalRel, footerNavigation, publicNavigation, socialLinks } from '../../lib/publicSite';
import { Icon } from '../landing/Artwork';
import { CampusBusLogo } from '../brand/CampusBusLogo';
import '../../styles/landing.css';

export function AccountLink({ tracking = false, className, signup = false }: { tracking?: boolean; className?: string; signup?: boolean }) {
  const { user, mustChangePassword } = useAuth();
  const studentTracking = tracking && (!user || user.role === 'student');
  const to = user
    ? accountDestination(user.role, mustChangePassword, studentTracking)
    : studentTracking ? studentAuthPath('/signin?role=student', true) : signup ? '/choose-role?intent=signup' : '/choose-role';
  const label = signup ? 'Get Started with CampusBus' : studentTracking ? 'Track My Bus' : 'Login/Signup';

  return <Link className={className} to={to}>{label}{(tracking || signup) && <Icon name="arrow" />}</Link>;
}

function PublicNavbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();

  return (
    <header className="lp-header" onKeyDown={(event) => {
      if (menuOpen && event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }}>
      <Link to="/" className="lp-brand" aria-label="CampusBus" onClick={() => setMenuOpen(false)}><CampusBusLogo /><Wordmark /></Link>
      <button ref={menuButton} className="lp-button lp-menu-toggle" type="button" aria-expanded={menuOpen}
        aria-controls="public-nav" onClick={() => setMenuOpen(!menuOpen)}>
        <Icon name="menu" /> Menu
      </button>
      <nav id="public-nav" className="lp-nav" aria-label="Main navigation" data-open={menuOpen}>
        <ul>
          {publicNavigation.map(({ to, label }) => (
            <li key={to}>
              <Link to={to} aria-current={pathname.replace(/\/$/, '') === to ? 'page' : undefined} onClick={() => {
                setMenuOpen(false);
                if (to === '/#features' && window.location.hash === '#features') {
                  document.getElementById('features')?.focus();
                }
              }}>{label}</Link>
            </li>
          ))}
        </ul>
        <div className="lp-nav-actions">
          <AccountLink className="lp-button lp-primary" />
        </div>
      </nav>
    </header>
  );
}

function PublicFooter({ home }: { home: boolean }) {
  return (
    <footer className={home ? 'lp-footer lp-footer-home' : 'lp-footer'}>
      <div className="lp-footer-main">
        <Link to="/" className="lp-brand" aria-label="CampusBus"><CampusBusLogo /><Wordmark /></Link>
        <nav aria-label="Footer navigation">
          <ul>{footerNavigation.map(({ to, label }) => (
            <li key={to} className={to === '/code-of-conduct' ? 'lp-footer-conduct' : undefined}>
              <Link to={to}>{label}</Link>
            </li>
          ))}</ul>
        </nav>
      </div>
      <p className="lp-attribution">Made with ❤️ by <a href={socialLinks.instagram.href} target="_blank" rel={externalRel}>nitishdotdev</a></p>
    </footer>
  );
}

export function PublicLayout() {
  const { pathname, hash, key } = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef(new Map<string, number>());
  const previousKey = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const previous = previousKey.current;
    previousKey.current = key;
    const anchor = hash === '#features' || hash === '#faq' || hash === '#tracking'
      ? document.getElementById(hash.slice(1))
      : null;
    const restored = navigationType === 'POP' ? positions.current.get(key) : undefined;
    if (restored !== undefined) {
      window.scrollTo(0, restored);
    } else if (anchor) {
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView();
    } else if (previous && key !== previous && navigationType !== 'POP') {
      window.scrollTo(0, 0);
      document.getElementById('main')?.focus({ preventScroll: true });
    }
    const recordScroll = () => positions.current.set(key, window.scrollY);
    recordScroll();
    window.addEventListener('scroll', recordScroll, { passive: true });
    return () => window.removeEventListener('scroll', recordScroll);
  }, [hash, key, navigationType]);

  return (
    <div className="landing">
      <div className="lp-container">
        <PublicNavbar key={pathname} />
        <main id="main" tabIndex={-1}><Outlet /></main>
        <PublicFooter home={pathname === '/'} />
      </div>
    </div>
  );
}
