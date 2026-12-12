import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AuthForm } from '../components/auth/AuthLayout';
import { BrandedLoading } from '../components/brand/CampusBusLogo';
import { PasswordField } from '../components/auth/PasswordField';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

export function AccountEmailLink() {
  const [link, setLink] = useState(() => ({ fragment: window.location.hash, revision: 0 }));
  useEffect(() => {
    function removeFragment() {
      history.replaceState(history.state, '', window.location.pathname + window.location.search);
    }
    function onHashChange() {
      const fragment = window.location.hash;
      if (!fragment) return;
      setLink((current) => ({ fragment, revision: current.revision + 1 }));
      removeFragment();
    }
    if (window.location.hash) removeFragment();
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  return <AccountLinkForm key={link.revision} fragment={link.fragment} />;
}

function AccountLinkForm({ fragment }: { fragment: string }) {
  const params = new URLSearchParams(fragment.slice(1));
  const link = { token: params.get('token'), purpose: params.get('purpose') };
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const { loading } = useAuth();
  const valid = /^[A-Za-z0-9_-]{43}$/.test(link.token ?? '') &&
    (link.purpose === 'setup' || link.purpose === 'reset' || link.purpose === 'verify');
  const verifying = link.purpose === 'verify';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    if (!verifying && password !== confirm) { setError('The passwords do not match.'); return; }
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/auth/account-link', { ...link, ...(verifying ? {} : { newPassword: password }) });
      setPassword('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'This link could not be used.');
    } finally {
      setBusy(false);
    }
  }

  return <AuthForm title={verifying ? 'Verify your recovery email' : 'Choose your password'} role="student">
    {!valid && <p className="alert alert-error" role="alert">This account link is incomplete. Open the full link from your email.</p>}
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {done && <>
      <p role="status">{verifying ? 'Your recovery email is verified.' : 'Your password was saved.'}</p>
      <a href="/choose-role">Continue to CampusBus</a>
    </>}
    {valid && !done && <form onSubmit={submit}>
      {!verifying && <>
        <PasswordField id="link-password" label="New password (10+ characters)" minLength={10} maxLength={128}
          autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <PasswordField id="link-confirm" label="Confirm new password" autoComplete="new-password"
          value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </>}
      <button className="cb-auth-action" disabled={busy || loading}>{verifying ? 'Verify email' : 'Save password'}</button>
    </form>}
  </AuthForm>;
}

export function VerifyRecoveryEmail() {
  const { user, loading } = useAuth();
  const [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  if (loading) return <BrandedLoading>Checking your session…</BrandedLoading>;
  if (!user) return <Navigate to="/choose-role" replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<{ alreadyVerified: boolean }>('POST', '/api/auth/recovery-email', { currentPassword: current });
      setCurrent('');
      setNotice(result.alreadyVerified ? 'Your recovery email is already verified.' : 'Open the verification link sent to your account email.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The verification link could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  return <AuthForm title="Verify recovery email" role={user.role}>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {notice ? <p role="status">{notice}</p> : <form onSubmit={submit}>
      <PasswordField id="verification-password" label="Current password" autoComplete="current-password"
        value={current} onChange={(e) => setCurrent(e.target.value)} required />
      <button className="cb-auth-action" disabled={busy}>Send verification link</button>
    </form>}
    <Link to="/account/password">Back to account security</Link>
  </AuthForm>;
}
