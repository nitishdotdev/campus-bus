import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { HOME_BY_ROLE, useAuth } from '../lib/auth';

const MIN = 10;

/**
 * Password change. Reached directly after an administrator issues a temporary password,
 * and voluntarily from the account menu later. Every other page redirects here until the
 * temporary password has been replaced.
 */
export function ChangePassword() {
  const { user, mustChangePassword, changePassword, loading } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <p className="page-loading" role="status">Loading…</p>;
  if (!user) return <Navigate to="/signin" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < MIN) return setError(`The new password must be at least ${MIN} characters.`);
    if (next !== confirm) return setError('The new passwords do not match.');
    if (next === current) return setError('Choose a password that is different from the current one.');
    setBusy(true);
    try {
      await changePassword(current, next);
      navigate(HOME_BY_ROLE[user.role], { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password. Try again.');
      if (err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED') navigate('/signin', { replace: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <main id="main" tabIndex={-1} className="card auth-card">
        <h1>{mustChangePassword ? 'Set a new password' : 'Change password'}</h1>
        {mustChangePassword && (
          <p className="alert alert-warn" role="status">
            The transport office issued a temporary password. Choose your own password to continue.
          </p>
        )}
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <form onSubmit={onSubmit} noValidate>
          <div className="field">
            <label htmlFor="cp-current">{mustChangePassword ? 'Temporary password' : 'Current password'}</label>
            <input id="cp-current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cp-new">New password ({MIN}+ characters)</label>
            <input id="cp-new" type="password" autoComplete="new-password" required minLength={MIN} value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cp-confirm">Confirm new password</label>
            <input id="cp-confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
        </form>
        <p className="fineprint">Saving signs out your other devices.</p>
      </main>
    </div>
  );
}
