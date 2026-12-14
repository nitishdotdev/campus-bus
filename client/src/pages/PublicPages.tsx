import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, RolePortrait } from '../components/landing/Artwork';
import { CampusBusLogo } from '../components/brand/CampusBusLogo';
import { AccountLink } from '../components/public/PublicLayout';
import { FaqAnswers } from '../components/public/FaqAnswers';
import { campusRoles, externalRel, socialLinks, supportEmail } from '../lib/publicSite';

export function PageHeader({ title, intro }: { title: string; intro: string }) {
  return (
    <header className="lp-info-header">
      <div><h1>{title}</h1><p>{intro}</p></div>
      <CampusBusLogo size={68} />
    </header>
  );
}

function SocialLinks() {
  const profiles = [
    { ...socialLinks.github, icon: 'github' },
    { ...socialLinks.linkedin, icon: 'linkedin' },
    { ...socialLinks.instagram, icon: 'instagram' },
  ] as const;
  return (
    <ul className="lp-social-links">
      {profiles.map(({ label, href, icon }) => (
        <li key={label}><a className="lp-button" href={href} target="_blank" rel={externalRel}><Icon name={icon} />{label}</a></li>
      ))}
    </ul>
  );
}

export function HowItWorks() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Your campus journey, simplified." intro="See how students, drivers and campus administrators use CampusBus to track buses and keep each other informed." />
      <section className="lp-info-section" aria-labelledby="tracking-process">
        <h2 id="tracking-process">How live tracking works</h2>
        <ol className="lp-process">
          <li className="lp-blue"><Icon name="pin" /><strong>Driver shares GPS</strong><p>The driver’s device sends location updates during an active trip.</p></li>
          <li className="lp-pink"><Icon name="route" /><strong>CampusBus updates the trip</strong><p>Accepted updates refresh the bus position and help track progress along the route.</p></li>
          <li className="lp-green"><Icon name="student" /><strong>Authorized accounts see the bus</strong><p>Students see buses on available routes. Administrators can monitor the fleet.</p></li>
        </ol>
        <p>Location and ETA availability depend on device permissions, connectivity, signal strength and recent GPS data. If a position goes stale, the map may show its last known location. <Link className="lp-text-link" to="/live-bus-tracking">See how live tracking handles weak signals and ETAs</Link>.</p>
      </section>
      <section className="lp-info-section" aria-labelledby="role-workflows">
        <h2 id="role-workflows">What you can do</h2>
        <div className="lp-info-grid">
          {campusRoles.map(({ role, name, color, steps }) => (
            <article className={`lp-info-card lp-${color}`} key={role}>
              <h3><Icon name={role} />{name}</h3>
              <ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol>
            </article>
          ))}
        </div>
      </section>
      <AccountLink className="lp-button lp-primary" tracking />
    </div>
  );
}

export function About() {
  return (
    <div className="lp-info-page">
      <PageHeader title="About CampusBus" intro="CampusBus brings bus tracking, routes, transport updates and fleet management into one place for students, drivers and campus administrators." />
      <div className="lp-info-grid lp-info-grid-pair">
        <section className="lp-info-card lp-pink">
          <h2>The problem</h2>
          <p>Students can spend time waiting without knowing where their bus is or when it might arrive. When service changes, transport offices need a reliable way to share updates and see which buses are still on the road.</p>
        </section>
        <section className="lp-info-card lp-blue">
          <h2>Our solution</h2>
          <p>Drivers share their location during trips. Students can check routes, stops, available ETAs and announcements. Administrators can monitor active trips and manage fleet operations from their dashboard.</p>
        </section>
      </div>
      <section className="lp-info-section" aria-labelledby="about-roles">
        <h2 id="about-roles">Built for three roles</h2>
        <ul className="lp-role-grid">
          {campusRoles.map(({ role, name, color, description }) => (
            <li className={`lp-role lp-${color}`} key={role}>
              <div className="lp-portrait"><RolePortrait role={role} /></div>
              <div className="lp-role-copy"><h3 className="lp-sticker lp-cream">{name}</h3><p>{description}</p></div>
            </li>
          ))}
        </ul>
      </section>
      <section className="lp-info-section">
        <h2>Our mission</h2>
        <p>Make campus transport easier to use and manage by giving people clear, accessible information about their bus service.</p>
      </section>
      <section className="lp-info-section">
        <h2>Meet the developer</h2>
        <p>CampusBus is built by Nitish Kumar Singh (nitishdotdev). Find the project and connect through these profiles.</p>
        <SocialLinks />
        <Link className="lp-text-link" to="/contact">Contact CampusBus</Link>
      </section>
    </div>
  );
}

const contactTopics = [
  ['General inquiries', 'Ask how CampusBus works or whether it’s available for your college.'],
  ['Technical support', 'Describe what happened and include your role and browser. Share no passwords or private location details.'],
  ['Bug reports', 'Include the page, steps to reproduce the problem, and what you expected. Remove personal details from screenshots.'],
  ['Feature suggestions', 'Tell us what you were trying to do and how CampusBus could help.'],
  ['Campus onboarding', 'Include your institution, your role, and what you need from a campus transport platform.'],
  ['Privacy inquiries', 'Ask about account data, corrections or deletion requests. Use your account email where possible.'],
] as const;

export function Contact() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Contact CampusBus" intro="Get help, share feedback, or ask about bringing CampusBus to your institution." />
      <section className="lp-info-card lp-blue">
        <h2>Email support</h2>
        <p>For account access or a temporary password, start with your campus transport office. Use the email below for product or privacy inquiries.</p>
        <a className="lp-button lp-primary" href={`mailto:${supportEmail}`}><Icon name="mail" />{supportEmail}</a>
      </section>
      <section className="lp-info-section" aria-labelledby="contact-topics">
        <h2 id="contact-topics">How we can help</h2>
        <ul className="lp-info-grid">
          {contactTopics.map(([topic, guidance]) => (
            <li className="lp-info-card" key={topic}>
              <h3><a href={`mailto:${supportEmail}?subject=${encodeURIComponent(`CampusBus: ${topic}`)}`}>{topic}</a></h3>
              <p>{guidance}</p>
            </li>
          ))}
        </ul>
      </section>
      <section id="security-reporting" className="lp-info-section">
        <h2>Security reports</h2>
        <p><a className="lp-text-link" href={`mailto:${supportEmail}?subject=CampusBus%20security%20report`}>Report a security concern privately</a>. Include the affected feature and potential impact. Do not include passwords, real student records or exact bus locations.</p>
      </section>
      <section className="lp-info-section"><h2>Developer profiles</h2><SocialLinks /></section>
    </div>
  );
}

function PolicySection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="lp-policy-section"><h2>{title}</h2>{children}</section>;
}

export function FrequentlyAskedQuestions() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Frequently Asked Questions" intro="Answers about tracking a bus, reading transport updates and getting your college on CampusBus." />
      <section className="lp-faq lp-faq-page" aria-label="CampusBus questions and answers">
        <div className="lp-faq-list">
          <FaqAnswers />
          <p>More about <Link className="lp-text-link" to="/live-bus-tracking">live tracking</Link>, <Link className="lp-text-link" to="/for-colleges">college onboarding</Link> and <Link className="lp-text-link" to="/privacy">privacy</Link>. Need help? <Link className="lp-text-link" to="/contact">Contact CampusBus</Link>.</p>
        </div>
      </section>
    </div>
  );
}

export function CodeOfConduct() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Code of Conduct" intro="How to use CampusBus respectfully and keep campus transport information safe." />
      <div className="lp-policy">
        <PolicySection title="Keep trip chat useful and respectful">
          <p>Use trip chat for relevant transport questions and updates. Do not harass, threaten, impersonate or discriminate against others. Do not post spam, false alerts or anyone’s private contact or location details.</p>
        </PolicySection>
        <PolicySection title="Use bus locations responsibly">
          <p>Use authorized bus locations to plan campus travel, not to follow or identify individuals. Do not collect or republish location data, share access credentials, or try to access another college’s transport records.</p>
        </PolicySection>
        <PolicySection title="Put safety first">
          <p>Drivers should set up or adjust location sharing only when safely parked. Do not use CampusBus while driving. For an emergency, contact the appropriate local emergency services or campus services directly rather than relying on this app or trip chat.</p>
        </PolicySection>
        <PolicySection title="Report problems">
          <p>Use the Report control on an eligible chat message, or <Link to="/contact">contact CampusBus</Link> about other misuse. Include only what is needed to identify the issue, and never share credentials or precise private locations.</p>
          <p>Authorized college administrators can review reported messages and hide them. Authorized administrators may restrict access to protect users or the service. For questions about an account restriction, contact your college transport office or use the support page.</p>
        </PolicySection>
      </div>
    </div>
  );
}

export function Privacy() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Privacy Policy" intro="How CampusBus handles account information, driver location, and data used to operate campus transport features." />
      <div className="lp-policy">
        <PolicySection title="Account and operational information">
          <p>CampusBus stores your name, email address, role, account status and password hash. It uses them to manage sign-in, sessions, permissions and account recovery. Transport staff can record assignments, trips, incidents, and announcements. Administrative changes may be recorded in an audit history.</p>
        </PolicySection>
        <PolicySection title="Driver GPS and who can see it">
          <p>When a driver enables location sharing for an active trip, CampusBus receives coordinates, time and accuracy. The device may also supply speed and heading. Those updates help position the bus on the map, track route progress, and estimate arrival times when enough data is available. Student tracking uses bus positions and does not request student GPS.</p>
          <p>Authorized students can see the latest available bus positions for enabled routes at their college. Authorized administrators can monitor their college’s fleet. The public landing page uses fictional demo data.</p>
        </PolicySection>
        <PolicySection title="Cookies and browser storage">
          <p>CampusBus sets the necessary <code>cb_session</code> cookie when you sign in. It keeps your browser connected to your authorized account. Sign out to end your session.</p>
          <p>Your browser can remember your theme, tracked bus selection and browser alert preference. It can also cache the public offline help page. You can switch browser alerts off in your dashboard or browser and clear this site’s data to remove local preferences and cached pages. Clearing local data does not delete information saved against your account, such as saved routes, boarding preferences, notification settings or which announcements you’ve read.</p>
          <p>CampusBus does not use third-party analytics trackers, session recordings or advertising trackers.</p>
        </PolicySection>
        <PolicySection title="Operational diagnostics">
          <p>CampusBus logs API request paths, methods, statuses and response times to diagnose failures, and uses network information to prevent abuse. For signed-in accounts, unexpected browser errors can report the dashboard area, a short error category and the release revision. These diagnostic reports do not include the error message or the record identifier from the browser URL.</p>
        </PolicySection>
        <PolicySection title="Feedback and product measurement">
          <p>If you send feedback in Settings, the platform team can read your message and optional rating. Please do not include personal contact details, precise locations or passwords. Feedback expires after 90 days. Use Settings to remove your submitted messages and ratings sooner. A short account-linked record of the submission remains to enforce the daily limit.</p>
          <p>When first-party product measurement is enabled, CampusBus can record that an account saved a new route or started a production trip on a reporting day. This record uses the account, role and date, without the route, GPS coordinates or trip details. It stays in the CampusBus database for up to 91 calendar days and is used to produce aggregate reports for authorized platform staff.</p>
        </PolicySection>
        <PolicySection title="Trip chat">
          <p>Students who join an eligible trip can see messages and sender names in that trip’s chat. The assigned driver can read the archive after the trip ends. College administrators can review reported messages and hide them. A scheduled cleanup removes messages and associated reports according to your college’s configured chat retention.</p>
        </PolicySection>
        <PolicySection title="Service providers and maps">
          <p>Vercel serves the website, Render hosts the API, and Neon provides the database. Interactive maps may load tiles from OpenStreetMap or, when configured, Geoapify. The tile provider receives browser network information and the map area requested, not CampusBus account records or trip telemetry payloads. The public demo can also use an offline map; its bus locations are simulated. External links lead to services with their own privacy practices.</p>
        </PolicySection>
        <PolicySection title="Security and retention">
          <p>CampusBus uses role-based controls, password hashing and hashed session tokens. A scheduled cleanup removes raw GPS samples older than the configured retention window and removes expired or revoked sessions and expired live-connection tickets. CampusBus stores the latest bus position separately. The raw GPS cleanup does not apply to that position, trip records, incident reports or audit records.</p>
        </PolicySection>
        <PolicySection title="Privacy and account requests">
          <p>Use the privacy inquiry option on the <Link to="/contact">contact page</Link> to request access, correction or deletion of your data, or to raise a privacy concern. Include your account email and enough detail to identify the request. Keep passwords out of your message. CampusBus provides an email request channel and has no self-service account deletion. Disabling an account stops access and leaves the account record in place.</p>
        </PolicySection>
      </div>
    </div>
  );
}

export function Terms() {
  return (
    <div className="lp-info-page">
      <PageHeader title="Terms of Service" intro="The terms for accessing CampusBus and using its account, tracking, and communication features." />
      <div className="lp-policy">
        <PolicySection title="Acceptance and access">
          <p>These terms apply to your use of CampusBus. Use the account and features authorized for you. Students select a college that accepts public sign-ups, or use a private invitation from their college. Selecting a college is a self-declaration, not verification of institutional affiliation. Drivers and administrators sign in with an account created by authorized staff.</p>
        </PolicySection>
        <PolicySection title="Account responsibilities and acceptable use">
          <p>Provide accurate information, keep credentials private, and report suspected unauthorized use. Access only the routes, accounts and data you are permitted to use. Do not impersonate others, misuse location data, submit false reports, interfere with the service, or bypass access controls. Authorized administrators can disable accounts to protect security or prevent misuse.</p>
        </PolicySection>
        <PolicySection title="Tracking, estimates and availability">
          <p>Bus locations, next stops, schedules and ETAs are informational. Availability and accuracy depend on device permissions, GPS, connectivity, traffic and campus operations. Confirm time-sensitive travel with your transport office. CampusBus does not operate buses or provide emergency response. For an emergency, contact the appropriate emergency or campus services directly.</p>
        </PolicySection>
        <PolicySection title="Intellectual property and responsibility">
          <p>CampusBus branding and content remain subject to the rights of their owners. Third-party material, including map tiles, is subject to its own terms and attribution. The campus transport provider is responsible for operating its transport service. These terms do not limit rights or responsibilities that applicable law makes non-waivable.</p>
        </PolicySection>
        <PolicySection title="Changes and contact">
          <p>See this page for the current terms. For questions about these terms, <Link to="/contact">contact CampusBus</Link>. See the <Link to="/privacy">privacy policy</Link> for information about data handling and the <Link to="/code-of-conduct">Code of Conduct</Link> for behavior and reporting rules.</p>
        </PolicySection>
      </div>
    </div>
  );
}
