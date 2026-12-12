import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { AuthForm } from './AuthLayout';
import { PasswordField } from './PasswordField';

export function PasswordRecovery({ role, loginUrl, onComplete }: {
  role: 'student' | 'driver';
  loginUrl: string;
  onComplete: () => void;
}) {
  const [step, setStep] = useState<'email' | 'code' | 'password'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const pending = useRef(false);
  const emailId = 'recovery-email';
  const codeId = 'recovery-code';
  const seconds = Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    if (step !== 'code') return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [step]);

  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) {
      setError(err instanceof ApiError && err.code !== 'VALIDATION_FAILED'
        ? err.message : 'Check the information and try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const requestCode = () => perform(async () => {
    const result = await api<{ resendAfterSeconds: number }>('POST', '/api/auth/password-recovery/start', { email, role });
    const sentAt = Date.now();
    setNow(sentAt);
    setResendAt(sentAt + result.resendAfterSeconds * 1000);
    setCode('');
    setNotice('If an eligible account matches, look for a code in your inbox. It expires after 10 minutes.');
    setStep('code');
  });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (step === 'email') void requestCode();
    else if (step === 'code') void perform(async () => {
      await api('POST', '/api/auth/password-recovery/verify', { email, role, code });
      setCode('');
      setNotice('Code verified. Choose a new password.');
      setStep('password');
    });
    else if (password !== confirmation) setError('The passwords don’t match.');
    else void perform(async () => {
      await api('POST', '/api/auth/password-recovery/reset', { role, newPassword: password });
      setPassword('');
      setConfirmation('');
      onComplete();
    });
  };

  return (
    <AuthForm title="Reset password" role={role}>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <form onSubmit={submit} aria-busy={busy}>
        {step === 'email' && <div className="field">
          <label htmlFor={emailId}>Registered email</label>
          <input id={emailId} type="email" autoComplete="email" required maxLength={254} value={email}
            onChange={(e) => setEmail(e.target.value)} />
        </div>}
        {step === 'code' && <div className="field">
          <label htmlFor={codeId}>Six-digit verification code</label>
          <input id={codeId} type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
        </div>}
        {step === 'password' && <>
          <p>Use at least 10 characters.</p>
          <PasswordField id="recovery-password" label="New password" autoComplete="new-password" minLength={10} maxLength={128}
            required value={password} onChange={(e) => setPassword(e.target.value)} />
          <PasswordField id="recovery-confirmation" label="Confirm new password" autoComplete="new-password" minLength={10} maxLength={128}
            required value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        </>}
        <button className="cb-auth-action" disabled={busy} type="submit">
          {busy ? 'Please wait…' : step === 'email' ? 'Send verification code' : step === 'code' ? 'Verify code' : 'Save new password'}
        </button>
        {step === 'code' && <button type="button" className="cb-recovery-secondary" disabled={busy || seconds > 0}
          onClick={() => void requestCode()}>{seconds > 0 ? `Resend in ${seconds}s` : 'Resend code'}</button>}
      </form>
      {step !== 'email' && <button type="button" className="cb-recovery-secondary" disabled={busy}
        onClick={() => { setStep('email'); setNotice(''); setError(''); setCode(''); setPassword(''); setConfirmation(''); }}>
        Start over
      </button>}
      <Link className="cb-recovery-secondary" to={loginUrl}>Back to sign in</Link>
    </AuthForm>
  );
}
