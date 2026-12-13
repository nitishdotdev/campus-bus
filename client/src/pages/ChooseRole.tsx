import { Link, useSearchParams } from 'react-router-dom';
import { AuthLayout, AuthPortrait, roleNames } from '../components/auth/AuthLayout';
import { Accent, CornerFoliage, Icon } from '../components/landing/Artwork';
import { TryDemo } from '../components/demo/TryDemo';

const roles = [
  {
    role: 'student', action: 'Continue as Student',
    description: 'Track campus buses, view schedules, routes, and live status updates.',
    features: ['View bus schedules', 'See routes & stops', 'Check running status', 'Track buses live'],
  },
  {
    role: 'driver', action: 'Continue as Driver',
    description: 'Manage your trips, share your bus location, and update trip status.',
    features: ['Start & end trips', 'View your assigned bus', 'Share GPS location', 'Update trip status'],
  },
  {
    role: 'admin', action: 'Admin Login',
    description: 'Manage the entire bus system — buses, routes, drivers, and schedules.',
    features: ['Manage buses & routes', 'Manage driver accounts', 'Post announcements', 'Monitor the live fleet'],
  },
] as const;

export function ChooseRole() {
  const [params] = useSearchParams();
  const registration = params.get('intent') === 'signup';
  return (
    <AuthLayout selection>
      <main id="main" tabIndex={-1} className="cb-role-main">
        <div className="cb-role-heading">
          <Accent className="cb-heading-accent" />
          <p className="cb-role-sticker">Login / Signup</p>
          <h1>Choose Your Role</h1>
          <p className="cb-role-subtitle">Select how you want to use CampusBus.</p>
          <Accent className="cb-heading-accent cb-heading-accent-end" />
        </div>
        <div className="cb-role-grid">
          {roles.map(({ role, action, description, features }) => (
            <section className={`cb-role-card cb-role-${role}`} key={role} aria-label={roleNames[role]}>
              <AuthPortrait role={role} />
              <div className="cb-role-content">
                <h2>{description}</h2>
                <ul>{features.map((feature) => (
                  <li key={feature}><svg aria-hidden="true" viewBox="0 0 20 20"><path d="m3 10 4 4L17 4" /></svg>{feature}</li>
                ))}</ul>
                <Link className="cb-auth-action" to={role === 'student' && registration ? '/signup' : `/signin?role=${role}`}>
                  {action}<Icon name="arrow" />
                </Link>
              </div>
            </section>
          ))}
        </div>
        {!registration && <p className="cb-role-registration"><Link to="/signup">Create a student account</Link></p>}
        <TryDemo />
      </main>
      <footer className="cb-auth-footer">
        <CornerFoliage />
        <Link to="/"><span aria-hidden="true">← </span>Return to Home Page</Link>
        <CornerFoliage />
      </footer>
    </AuthLayout>
  );
}
