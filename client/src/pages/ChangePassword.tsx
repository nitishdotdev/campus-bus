import { SessionUnavailable } from '../components/SessionUnavailable';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AuthForm } from '../components/auth/AuthLayout';
import { PasswordField } from '../components/auth/PasswordField';
import { ApiError } from '../lib/api';
import { accountDestination, prefersTracking, studentAuthPath, useAuth } from '../lib/auth';

const MIN = 10;

/**
 * Password change. Reached directly after an administrator issues a temporary password,
 * and voluntarily from the account menu later. Every other page redirects here until the
 * temporary password has been replaced.
 */
export function ChangePassword() {
  const { user, mustChangePassword, changePassword, loading, sessionUnavailable, retrySession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tracking = prefersTracking(params);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <p className="page-loading" role="status">Loading…</p>;
  if (sessionUnavailable) return <SessionUnavailable retry={retrySession} />;
  if (!user) return <Navigate to="/choose-role" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < MIN) return setError(`The new password must be at least ${MIN} characters.`);
    if (next !== confirm) return setError('The new passwords do not match.');
    if (next === current) return setError('Choose a password that is different from the current one.');
    setBusy(true);
    try {
      await changePassword(current, next);
      navigate(accountDestination(user.role, false, tracking), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password. Try again.');
      if (err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED') {
        // Reinitialize the auth provider so a stale in-memory session cannot redirect back here.
        window.location.replace(user.role === 'student'
          ? studentAuthPath('/signin?role=student', tracking)
          : `/signin?role=${user.role}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthForm title={mustChangePassword ? 'Set a new password' : 'Change password'} role={user.role}>
        {mustChangePassword && (
          <p className="alert alert-warn" role="status">
            The transport office issued a temporary password. Choose your own password to continue.
          </p>
        )}
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <form onSubmit={onSubmit} noValidate>
          <PasswordField id="cp-current" label={mustChangePassword ? 'Temporary password' : 'Current password'} autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          <PasswordField id="cp-new" label={`New password (${MIN}+ characters)`} autoComplete="new-password" required minLength={MIN} value={next} onChange={(e) => setNext(e.target.value)} />
          <PasswordField id="cp-confirm" label="Confirm new password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <button className="cb-auth-action" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
        </form>
        <p className="fineprint">Saving signs out your other devices.</p>
    </AuthForm>
  );
}
