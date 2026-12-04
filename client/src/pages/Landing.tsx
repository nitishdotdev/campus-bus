import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { HOME_BY_ROLE, PASSWORD_CHANGE_PATH, useAuth } from '../lib/auth';
import { Accent, BusMark, CampusBuilding, Icon, RolePortrait, StreetBus, type IconName } from '../components/landing/Artwork';
import { TrackingPreview } from '../components/landing/TrackingPreview';
import '../styles/landing.css';

const navigation = [['#features', 'Features'], ['#roles', 'Roles'], ['#tracking', 'Tracking'], ['#faq', 'FAQ']];

const features: { icon: IconName; name: string; secondLine?: string; color: string; description: string }[] = [
  { icon: 'pin', name: 'Live', secondLine: 'Tracking', color: 'cream', description: 'See your campus buses move in real time on the map with GPS.' },
  { icon: 'route', name: 'Route &', secondLine: 'Stops', color: 'blue', description: 'Browse bus routes, view ordered stops, and check schedules.' },
  { icon: 'megaphone', name: 'Announcements', color: 'green', description: 'Get important campus transport updates in one place.' },
  { icon: 'alert', name: 'Emergency', secondLine: 'Alerts', color: 'pink', description: 'Drivers can report breakdowns and other incidents to the transport office.' },
  { icon: 'layers', name: 'Separate', secondLine: 'Dashboards', color: 'blue', description: 'Dedicated dashboards for students, drivers, and admins, with the right tools for each role.' },
];

const roles = [
  { role: 'student', name: 'Student', color: 'blue', description: 'Track buses live, check the next stop and ETA, and stay updated.' },
  { role: 'driver', name: 'Driver', color: 'pink', description: 'Manage your trips, update trip status, and keep students informed.' },
  { role: 'admin', name: 'Admin', color: 'green', description: 'Get live fleet visibility and manage routes, buses, and announcements.' },
] as const;

function LandingHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <header className="lp-header" onKeyDown={(event) => {
      if (menuOpen && event.key === 'Escape') {
        setMenuOpen(false);
        event.currentTarget.querySelector('button')?.focus();
      }
    }}>
      <Link to="/" className="lp-brand"><BusMark front /> CampusBus</Link>
      <button className="lp-button lp-menu-toggle" type="button" aria-expanded={menuOpen} aria-controls="landing-nav" onClick={() => setMenuOpen(!menuOpen)}>
        <Icon name="menu" /> Menu
      </button>
      <nav id="landing-nav" className="lp-nav" aria-label="Main navigation" data-open={menuOpen}>
        <ul>{navigation.map(([href, label]) => <li key={href}><a href={href} onClick={() => setMenuOpen(false)}>{label}</a></li>)}</ul>
        <div className="lp-nav-actions">
          <Link className="lp-button" to="/choose-role">Login</Link>
          <Link className="lp-button lp-primary" to="/choose-role?intent=signup">Get Started</Link>
        </div>
      </nav>
    </header>
  );
}

function SectionTitle({ id, title, caption }: { id: string; title: string; caption: string }) {
  return (
    <div className="lp-section-title">
      <h2 id={id} className="lp-sticker lp-primary">{title}</h2>
      <Accent />
      <span className="lp-rule" aria-hidden="true" />
      <p>{caption}</p>
      <span className="lp-section-bolt"><Icon name="bolt" /></span>
    </div>
  );
}

export function Landing() {
  const { user, loading, mustChangePassword } = useAuth();
  if (!loading && user) return <Navigate to={mustChangePassword ? PASSWORD_CHANGE_PATH : HOME_BY_ROLE[user.role]} replace />;

  return (
    <div className="landing">
      <div className="lp-container">
        <LandingHeader />
        <main id="main" tabIndex={-1}>
          <div className="lp-hero">
            <div className="lp-hero-copy">
              <p className="lp-sticker lp-pink lp-ready">Campus Ready</p>
              <h1><span>Never miss</span>{' '}<span>your campus</span>{' '}<span>bus again.</span></h1>
              <p className="lp-lead">Track campus buses live with GPS, check the next stop and ETA, get important announcements, and stay connected with your campus transport.</p>
              <div className="lp-hero-actions">
                <Link className="lp-button lp-primary" to="/student">Track Buses <Icon name="arrow" /></Link>
                <a className="lp-button" href="#tracking">View Demo <Icon name="play" /></a>
              </div>
              <ul className="lp-hero-stickers">
                <li className="lp-sticker lp-green">Live GPS</li>
                <li className="lp-sticker lp-blue">Real-time</li>
                <li className="lp-sticker lp-pink">3 roles</li>
              </ul>
            </div>
            <TrackingPreview />
          </div>
          <section className="lp-section" id="features" tabIndex={-1} aria-labelledby="features-title">
            <SectionTitle id="features-title" title="Features" caption="All you need for campus transport" />
            <ul className="lp-feature-grid">
              {features.map(({ icon, name, secondLine, color, description }) => (
                <li className={`lp-feature lp-${color}`} key={name}>
                  <div className="lp-feature-icon"><Icon name={icon} /></div>
                  <h3>{name}{secondLine && <><br />{' '}{secondLine}</>}</h3>
                  <p>{description}</p>
                </li>
              ))}
            </ul>
          </section>
          <section className="lp-section" id="roles" tabIndex={-1} aria-labelledby="roles-title">
            <SectionTitle id="roles-title" title="Built for 3 roles" caption="A single platform for the entire campus fleet" />
            <ul className="lp-role-grid">
              {roles.map(({ role, name, color, description }) => (
                <li className={`lp-role lp-${color}`} key={name}>
                  <div className="lp-portrait"><RolePortrait role={role} /></div>
                  <div className="lp-role-copy">
                    <h3 className="lp-sticker lp-cream">{name}</h3>
                    <p>{description}</p>
                  </div>
                  <Accent className="lp-role-accent" />
                </li>
              ))}
            </ul>
          </section>
          <section className="lp-final" aria-labelledby="final-title">
            <div className="lp-final-bus"><StreetBus /></div>
            <div className="lp-final-copy">
              <h2 id="final-title">A simple, workable<br className="lp-final-break" /> campus transport solution.</h2>
              <p>Live tracking. Clear updates. Full fleet control.</p>
            </div>
            <div className="lp-final-campus"><CampusBuilding /></div>
            <Link className="lp-button lp-final-button" to="/choose-role?intent=signup">Get Started with CampusBus <Icon name="arrow" /></Link>
          </section>
          <section className="lp-section lp-faq" id="faq" tabIndex={-1} aria-labelledby="faq-title">
            <h2 id="faq-title" className="lp-sticker lp-primary">FAQ</h2>
            <div>
              <details><summary>Who can sign up?</summary><p>Students can create an account. The transport office provides driver and administrator accounts.</p></details>
              <details><summary>When can I see a bus and its ETA?</summary><p>Bus positions appear when a driver shares GPS during an active trip. CampusBus shows an ETA when enough recent location data is available.</p></details>
              <details><summary>Does the demo show real buses?</summary><p>The demo uses a fictional bus, stops and times. Sign in to see your campus routes and authorized tracking data.</p></details>
            </div>
          </section>
        </main>
        <footer className="lp-footer">
          <Link to="/" className="lp-brand"><BusMark front /> CampusBus</Link>
          <Link to="/choose-role">Login</Link>
        </footer>
      </div>
    </div>
  );
}
