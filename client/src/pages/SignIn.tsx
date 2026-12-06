import { useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams, useNavigate } from 'react-router-dom';
import { ROLES } from '@campusbus/shared';
import { AuthForm } from '../components/auth/AuthLayout';
import { PasswordField } from '../components/auth/PasswordField';
import { ApiError } from '../lib/api';
import { accountDestination, prefersTracking, studentAuthPath, useAuth } from '../lib/auth';

export function SignIn() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tracking = prefersTracking(params);
  const selectedRole = params.get('role');
  const role = ROLES.find((candidate) => candidate === selectedRole);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!role) return <Navigate to="/choose-role" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user, mustChangePassword } = await signIn(email, password, role);
      navigate(accountDestination(user.role, mustChangePassword, tracking), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthForm title="Sign in" role={role}>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <form onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <PasswordField id="password" name="password" label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="cb-auth-action" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      {role === 'student' && <p>New student? <Link to={studentAuthPath('/signup', tracking)}>Create an account</Link>.</p>}
      {role === 'driver' && <p>Your campus transport administrator provides your driver account.</p>}
      <details>
        <summary>Need help signing in?</summary>
        <p>{role === 'admin'
          ? 'Contact your CampusBus service operator for administrator account help.'
          : 'Contact your campus transport office. An administrator can issue a temporary password for a student or driver account.'}</p>
      </details>
    </AuthForm>
  );
}
