import { Link } from 'react-router-dom';
import { AuthLayout, AuthPortrait } from '../../components/auth/AuthLayout';
import { Accent, CornerFoliage, Icon } from '../../components/landing/Artwork';

// Public entry to the demo. It does not use PublicAuth, so a signed-in visitor can still open a demo
// without being redirected to their real dashboard.

const demoRoles = [
  {
    role: 'student' as const,
    title: 'Student Demo',
    description: 'Explore live bus tracking, routes, schedules, estimated arrival times, saved buses and transport announcements.',
    path: '/demo/student'
  },
  {
    role: 'driver' as const,
    title: 'Driver Demo',
    description: 'Start a simulated trip on your assigned bus, follow its route, send updates and review trip history.',
    path: '/demo/driver'
  },
  {
    role: 'admin' as const,
    title: 'College Admin Demo',
    description: 'Explore a sample fleet, routes, live activity and announcements with simulated college data.',
    path: '/demo/admin'
  }
];

export function DemoLanding() {
  return (
    <AuthLayout selection>
      <main id="main" tabIndex={-1} className="cb-role-main">
        <div className="cb-role-heading">
          <Accent className="cb-heading-accent" />
          <p className="cb-role-sticker">Live demo</p>
          <h1>Try CampusBus</h1>
          <p className="cb-role-subtitle">No signup is required, and all demonstration data is simulated.</p>
          <Accent className="cb-heading-accent cb-heading-accent-end" />
        </div>
        <div className="cb-role-grid">
          {demoRoles.map(({ role, title, description, path }) => (
            <section className={`cb-role-card cb-role-${role}`} key={role} aria-labelledby={`demo-${role}-title`}>
              <AuthPortrait role={role} />
              <div className="cb-role-content">
                <h2 id={`demo-${role}-title`}>{title}</h2>
                <p>{description}</p>
                <Link className="cb-auth-action" to={path}>Explore Dashboard<Icon name="arrow" /></Link>
              </div>
            </section>
          ))}
        </div>
        <p className="cb-role-registration"><Link to="/choose-role">Sign in or create an account</Link></p>
      </main>
      <footer className="cb-auth-footer">
        <CornerFoliage />
        <Link to="/"><span aria-hidden="true">← </span>Return to Home Page</Link>
        <CornerFoliage />
      </footer>
    </AuthLayout>
  );
}
