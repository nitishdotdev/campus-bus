import { lazy, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { ROLES } from '@campusbus/shared';
import { AuthForm } from '../components/auth/AuthLayout';
import { PasswordRecovery } from '../components/auth/PasswordRecovery';
import { PasswordField } from '../components/auth/PasswordField';
import { TryDemo } from '../components/demo/TryDemo';
import { ApiError } from '../lib/api';
import { accountDestination, prefersTracking, studentAuthPath, useAuth } from '../lib/auth';

const PlatformLogin = lazy(() => import('./platform/PlatformLogin').then((m) => ({ default: m.PlatformLogin })));

export function SignIn() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const tracking = prefersTracking(params);
  const selectedRole = params.get('role');
  const role = ROLES.find((candidate) => candidate === selectedRole);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!role) return <Navigate to="/choose-role" replace />;
  if (role === 'admin') return <PlatformLogin unified />;
  const signInParams = new URLSearchParams(params);
  signInParams.delete('recovery');
  const loginUrl = `/signin?${signInParams}`;
  if (params.get('recovery') === '1') {
    return <PasswordRecovery key={role} role={role} loginUrl={loginUrl}
      onComplete={() => navigate(loginUrl, { replace: true, state: { recovered: true } })} />;
  }
  signInParams.set('recovery', '1');

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await signIn(email, password, role);
      if ('mfa' in result) throw new Error('Unexpected sign-in response.');
      navigate(accountDestination(result.user.role, result.mustChangePassword, tracking), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthForm title="Sign in" role={role}>
      {location.state?.recovered === true && <p role="status">Password updated. Sign in with your new password.</p>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <form onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <PasswordField id="password" name="password" label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Link className="cb-recovery-secondary" to={`/signin?${signInParams}`}>Forgot password?</Link>
        <button className="cb-auth-action" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      {role === 'student' && <p>New student? <Link to={studentAuthPath('/signup', tracking)}>Create an account</Link>.</p>}
      {role === 'driver' && <p>Your campus transport administrator provides your driver account.</p>}
      <details>
        <summary>Need help signing in?</summary>
        <p>Contact your campus transport office. An administrator can issue a temporary password for a student or driver account.</p>
      </details>
      {role === 'student' && <TryDemo />}
    </AuthForm>
  );
}
