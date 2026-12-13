import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AccountLink } from '../components/public/PublicLayout';
import { campusRoles, type PublicPath } from '../lib/publicSite';
import { PageHeader } from './PublicPages';

const exploreLinks: { to: PublicPath; label: string }[] = [
  { to: '/features', label: 'Features' },
  { to: '/for-students', label: 'For students' },
  { to: '/for-drivers', label: 'For drivers' },
  { to: '/for-colleges', label: 'For colleges' },
  { to: '/live-bus-tracking', label: 'Live bus tracking' },
  { to: '/faq', label: 'FAQ' },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="lp-info-section"><h2>{title}</h2>{children}</section>;
}

function Explore({ current }: { current: PublicPath }) {
  return (
    <Section title="Explore CampusBus">
      <ul className="lp-info-grid">
        {exploreLinks.filter(({ to }) => to !== current).map(({ to, label }) => (
          <li className="lp-info-card" key={to}><Link className="lp-text-link" to={to}>{label}</Link></li>
        ))}
      </ul>
    </Section>
  );
}

function roleSteps(role: 'student' | 'driver' | 'admin') {
  return campusRoles.find((entry) => entry.role === role)?.steps ?? [];
}

const featureCards = [
  { color: 'blue', title: 'Live bus map', text: 'See buses on your routes as accepted driver GPS updates arrive. Each bus shows a status label for how recent its position is.' },
  { color: 'pink', title: 'Routes and stops', text: 'Browse routes, open a route to see its stops, and check which buses are on it.' },
  { color: 'green', title: 'Arrival estimates', text: 'Estimates use recent bus speed and the distance to the next stop. If recent speed data is missing, CampusBus shows no estimate.' },
  { color: 'blue', title: 'Announcements and alerts', text: 'Transport offices publish updates for students and drivers, including alerts for delays and service changes.' },
  { color: 'pink', title: 'Driver trip workflow', text: 'Drivers start their assigned trip, share location while it is active, and end the trip when service finishes.' },
  { color: 'green', title: 'Trip chat', text: 'Students who join an eligible trip can see that trip’s chat. Administrators can review reported messages.' },
  { color: 'blue', title: 'Fleet management', text: 'Administrators manage buses, drivers, routes, schedules and assignments, and monitor active trips from one dashboard.' },
  { color: 'pink', title: 'Separate college data', text: 'Each college’s buses, routes, drivers and trips are kept separate from other colleges.' },
] as const;

export function Features() {
  return (
    <div className="lp-info-page">
      <PageHeader title="CampusBus features" intro="Live bus positions, routes and stops, arrival estimates, transport updates and fleet management for campus buses." />
      <Section title="What CampusBus includes">
        <ul className="lp-info-grid">
          {featureCards.map(({ color, title, text }) => (
            <li className={`lp-info-card lp-${color}`} key={title}><h3>{title}</h3><p>{text}</p></li>
          ))}
        </ul>
      </Section>
      <Section title="Find your path">
        <p>Students, drivers and college administrators each use CampusBus differently. Choose the page that matches your role.</p>
        <p><Link className="lp-text-link" to="/for-students">Student bus tracking</Link>, <Link className="lp-text-link" to="/for-drivers">driver solutions</Link> and <Link className="lp-text-link" to="/for-colleges">college transport management</Link>.</p>
      </Section>
      <Explore current="/features" />
    </div>
  );
}

export function ForStudents() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Track your college bus" intro="See where your bus is on a live map, check its route and stops, see arrival estimates when they are available, and read transport announcements." />
      <Section title="How to check your bus">
        <ol>{roleSteps('student').map((step) => <li key={step}>{step}</li>)}</ol>
      </Section>
      <Section title="Understanding the map">
        <p>Each bus shows a status label. <Link className="lp-text-link" to="/live-bus-tracking">Live bus tracking</Link> explains what the Live, Weak signal and Last known labels mean, and why arrival times are estimates.</p>
      </Section>
      <Section title="Your privacy">
        <p>CampusBus does not ask students to share their location. Students see bus positions only. The <Link className="lp-text-link" to="/privacy">Privacy Policy</Link> explains what is stored and who can see it.</p>
      </Section>
      <Section title="Get started">
        <AccountLink className="lp-button lp-primary" tracking />
      </Section>
      <Explore current="/for-students" />
    </div>
  );
}

export function ForDrivers() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Share your bus location during assigned trips" intro="Drivers sign in, start the assigned trip, and share GPS location while the trip is active." />
      <Section title="Before a trip">
        <ol>{roleSteps('driver').slice(0, 2).map((step) => <li key={step}>{step}</li>)}</ol>
      </Section>
      <Section title="During a trip">
        <ul>
          <li>Allow location access when CampusBus asks for it.</li>
          <li>If the connection drops, CampusBus retries the latest update and stops after repeated failures. Students then see the last accepted position with its status.</li>
        </ul>
      </Section>
      <Section title="Safety first">
        <p>Set up or adjust location sharing only when the vehicle is safely parked. Do not use CampusBus while driving.</p>
      </Section>
      <Section title="After the trip">
        <p>End the trip when service finishes. An ended trip is no longer tracked as active.</p>
      </Section>
      <Section title="Get started">
        <AccountLink className="lp-button lp-primary" tracking />
      </Section>
      <Explore current="/for-drivers" />
    </div>
  );
}

export function ForColleges() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Run campus transport from one dashboard" intro="Administrators manage buses, drivers, routes and schedules, monitor active trips, and publish updates for students and drivers." />
      <Section title="What administrators manage">
        <ul>
          <li>Buses, drivers, routes and stops</li>
          <li>Schedules and assignments of drivers to buses and trips</li>
          <li>Active trips and the fleet’s latest available locations</li>
          <li>Driver incident reports</li>
          <li>Announcements and alerts for students and drivers</li>
          <li>Reported trip chat messages, which can be reviewed and hidden</li>
        </ul>
      </Section>
      <Section title="How colleges are set up">
        <p>CampusBus supports more than one college. Each college has its own transport data, and students and administrators see only their own college’s buses, routes and announcements.</p>
        <p>Administrator and driver accounts are not open to public signup. <Link className="lp-text-link" to="/contact">Contact CampusBus</Link> to discuss onboarding for your institution.</p>
      </Section>
      <Explore current="/for-colleges" />
    </div>
  );
}

export function LiveBusTracking() {
  return (
    <div className="lp-info-page">
      <PageHeader title="How live campus bus tracking works" intro="A bus position comes from the driver’s device during an active trip. The server checks it, and the map then shows it with a status label." />
      <Section title="From driver to map">
        <ol>
          <li>The driver’s device sends a location update during an active trip.</li>
          <li>The server accepts only valid updates that are newer than the last accepted one.</li>
          <li>The map shows the accepted position. Updates arrive over a live connection; if that connection drops, the app checks for the latest position every 10 seconds.</li>
        </ol>
      </Section>
      <Section title="What the labels mean">
        <ul>
          <li><strong>Live:</strong> the last accepted update is recent and accurate. By default, that means within 15 seconds.</li>
          <li><strong>Weak signal:</strong> the update is older than the live window, or its accuracy is poor. By default, poor means worse than 50 metres.</li>
          <li><strong>Last known:</strong> the update is older than 60 seconds by default. The map shows the last accepted position, not a current one.</li>
          <li><strong>Offline:</strong> your connection to CampusBus is lost, so CampusBus cannot tell what has changed.</li>
          <li><strong>No position:</strong> no accepted position exists yet, so CampusBus shows none rather than guessing.</li>
        </ul>
        <p>These thresholds can be configured by the operator of the deployment.</p>
      </Section>
      <Section title="Arrival estimates">
        <p>CampusBus divides the remaining distance to the next stop by the bus’s recent speed. The speed is kept between 3 and 20 metres per second, and no estimate is shown when speed data is older than two minutes. Estimates include an uncertainty allowance and do not account for traffic or road conditions. Treat them as guidance, not a guarantee.</p>
      </Section>
      <Section title="Limits">
        <p>Map positions depend on the driver’s device GPS, signal strength and connectivity. CampusBus does not replace the transport office’s schedules or emergency services.</p>
      </Section>
      <Explore current="/live-bus-tracking" />
    </div>
  );
}
