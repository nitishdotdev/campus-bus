import { Link } from 'react-router-dom';
import { Accent, CampusBuilding, Icon, RolePortrait, StreetBus, type IconName } from '../components/landing/Artwork';
import { TrackingPreview } from '../components/landing/TrackingPreview';
import { AccountLink } from '../components/public/PublicLayout';
import { campusRoles, faqs } from '../lib/publicSite';

const features: { icon: IconName; name: string; secondLine?: string; color: string; description: string }[] = [
  { icon: 'pin', name: 'Live', secondLine: 'Tracking', color: 'cream', description: 'See your campus buses move in real time on the map with GPS.' },
  { icon: 'route', name: 'Route &', secondLine: 'Stops', color: 'blue', description: 'Browse bus routes, view ordered stops, and check schedules.' },
  { icon: 'megaphone', name: 'Announcements', color: 'green', description: 'Get important campus transport updates in one place.' },
  { icon: 'alert', name: 'Emergency', secondLine: 'Alerts', color: 'pink', description: 'Drivers can report breakdowns and other incidents to the transport office.' },
  { icon: 'layers', name: 'Separate', secondLine: 'Dashboards', color: 'blue', description: 'Dedicated dashboards for students, drivers, and admins, with the right tools for each role.' },
];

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
  return (
    <>
      <div className="lp-hero">
        <div className="lp-hero-copy">
          <p className="lp-sticker lp-pink lp-ready">Campus Ready</p>
          <h1><span>Never miss</span>{' '}<span>your campus</span>{' '}<span>bus again.</span></h1>
          <p className="lp-lead">Track your campus buses live with GPS, check the next stop and ETA, get important announcements, and give the admin live fleet visibility — all in one place.</p>
          <div className="lp-hero-actions">
            <AccountLink className="lp-button lp-primary" tracking />
            <Link className="lp-button" to="/about">About CampusBus</Link>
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
          {campusRoles.map(({ role, name, color, description }) => (
            <li className={`lp-role lp-${color}`} key={name}>
              <div className="lp-portrait"><RolePortrait role={role} /></div>
              <div className="lp-role-copy">
                <h3 className="lp-sticker lp-cream">{role === 'admin' ? 'Admins' : name}</h3>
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
        <AccountLink className="lp-button lp-final-button" signup />
      </section>
      <section className="lp-section lp-faq" id="faq" tabIndex={-1} aria-labelledby="faq-title">
        <h2 id="faq-title" className="lp-sticker lp-primary">FAQ</h2>
        <div className="lp-faq-list">
          {faqs.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
          <Link className="lp-text-link" to="/contact">Contact Us</Link>
        </div>
      </section>
    </>
  );
}
