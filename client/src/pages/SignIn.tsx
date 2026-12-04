import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { HOME_BY_ROLE, PASSWORD_CHANGE_PATH, useAuth } from '../lib/auth';

export function SignIn() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user, mustChangePassword } = await signIn(email, password);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(mustChangePassword ? PASSWORD_CHANGE_PATH : (from ?? HOME_BY_ROLE[user.role]), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-in failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">CB</span><span>CampusBus</span></Link>
      <main id="main" tabIndex={-1} className="card auth-card">
        <h1>Sign in</h1>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <form onSubmit={onSubmit} noValidate>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <p className="fineprint">New student? <Link to="/signup">Create an account</Link>. Driver and staff accounts are issued by the transport office.</p>
      </main>
    </div>
  );
}
