import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { platformApi, type MfaChallenge, type PlatformSignInResult } from '../../lib/platform';
import { usePlatformAuth } from '../../lib/platformAuth';
import { AuthForm } from '../../components/auth/AuthLayout';
import { PasswordField } from '../../components/auth/PasswordField';
import { TryDemo } from '../../components/demo/TryDemo';
import { accountDestination, useAuth } from '../../lib/auth';

type Stage = 'password' | 'mfa' | 'recovery' | 'codes';

const CHALLENGE_ENDED = ['CHALLENGE_INVALID', 'CHALLENGE_EXHAUSTED'];

export function PlatformLogin({ unified = false }: { unified?: boolean }) {
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const { status, establish, notice, clearNotice } = usePlatformAuth();
  const [stage, setStage] = useState<Stage>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [enrollmentCode, setEnrollmentCode] = useState('');
  const [needsEnrollment, setNeedsEnrollment] = useState(false);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [savedCodes, setSavedCodes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Signed in with no recovery codes to show: go to the dashboard.
  if (status === 'signedIn' && !codes) return <Navigate to="/super-admin/dashboard" replace />;

  function backToPassword(message: string) {
    setChallenge(null);
    setCode('');
    setRecoveryCode('');
    setStage('password');
    setError(message);
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    clearNotice();
    try {
      const authorization = needsEnrollment ? enrollmentCode.trim() : undefined;
      const result = unified
        ? await signIn(email, password, 'admin', authorization)
        : await platformApi.password(email, password, authorization);
      setPassword('');
      setEnrollmentCode('');
      setNeedsEnrollment(false);
      if (!('mfa' in result)) {
        navigate(accountDestination(result.user.role, result.mustChangePassword, false), { replace: true });
        return;
      }
      setChallenge(result.mfa);
      setStage('mfa');
    } catch (err) {
      setPassword('');
      if (err instanceof ApiError && err.code === 'ENROLLMENT_AUTHORIZATION_REQUIRED') setNeedsEnrollment(true);
      setError(err instanceof ApiError ? err.message : 'Sign-in could not be completed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function handleSignInResult(result: PlatformSignInResult) {
    if (result.recoveryCodes) {
      setCodes(result.recoveryCodes);
      setStage('codes');
    }
    establish(result);
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      handleSignInResult(await platformApi.totp(challenge.challenge, code.trim()));
      setCode('');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ENROLLMENT_AUTHORIZATION_REQUIRED') {
        setNeedsEnrollment(true);
        return backToPassword(err.message);
      }
      if (err instanceof ApiError && CHALLENGE_ENDED.includes(err.code)) return backToPassword(err.message);
      setCode('');
      setError(err instanceof ApiError ? err.message : 'Sign-in could not be completed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submitRecovery(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      handleSignInResult(await platformApi.recovery(challenge.challenge, recoveryCode.trim()));
      setRecoveryCode('');
    } catch (err) {
      if (err instanceof ApiError && CHALLENGE_ENDED.includes(err.code)) return backToPassword(err.message);
      setRecoveryCode('');
      setError(err instanceof ApiError ? err.message : 'Sign-in could not be completed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const enrolling = challenge?.purpose === 'enroll';

  return (
    <AuthForm title={unified ? "Sign in" : "Super Admin sign in"} role={unified ? "admin" : undefined}>
        {notice && <p className="alert alert-warn" role="status">{notice}</p>}
        {error && <p className="alert alert-error" role="alert">{error}</p>}

        {stage === 'password' && (
          <form onSubmit={submitPassword} noValidate aria-label="Administrator credentials">
            <div className="field">
              <label htmlFor={unified ? "email" : "sa-email"}>Email</label>
              <input id={unified ? "email" : "sa-email"} name="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <PasswordField id={unified ? "password" : "sa-password"} name="password" label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            {needsEnrollment && (
              <div className="field">
                <label htmlFor="sa-enrollment">One-time enrollment code from the platform operator</label>
                <input id="sa-enrollment" name="enrollmentCode" autoComplete="off" required value={enrollmentCode} onChange={(e) => setEnrollmentCode(e.target.value)} />
                <p className="muted">Authenticator setup needs this code. It expires after 15 minutes and works once.</p>
              </div>
            )}
            <button className={unified ? 'cb-auth-action' : 'btn btn-primary btn-block'} type="submit" disabled={busy}>
              {unified ? (busy ? 'Signing in…' : 'Sign in') : (busy ? 'Checking…' : 'Continue')}
            </button>
          </form>
        )}

        {stage === 'mfa' && challenge && (
          <form onSubmit={submitCode} noValidate aria-label="Verify your identity">
            {enrolling && challenge.enrollment ? (
              <section className="sa-enroll" aria-labelledby="sa-enroll-title">
                <h3 id="sa-enroll-title">Set up your authenticator</h3>
                <p>Add this account to your authenticator app by entering the setup key below. It is shown once.</p>
                <p><code className="sa-secret">{challenge.enrollment.manualKey}</code></p>
              </section>
            ) : (
              <p>Enter the 6-digit code from your authenticator app.</p>
            )}
            <div className="field">
              <label htmlFor="sa-code">{enrolling ? 'Code from your app' : 'Authenticator code'}</label>
              <input id="sa-code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
            <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify and sign in'}</button>
            {!enrolling && (
              <button className="btn btn-ghost btn-block" type="button" onClick={() => { setError(null); setStage('recovery'); }}>
                Use a recovery code instead
              </button>
            )}
            <button className="btn btn-ghost btn-block" type="button" onClick={() => backToPassword('')}>Start again</button>
          </form>
        )}

        {stage === 'recovery' && challenge && (
          <form onSubmit={submitRecovery} noValidate aria-label="Recovery sign-in">
            <p>Enter one unused recovery code. Each code works once, and using one does not change your authenticator.</p>
            <div className="field">
              <label htmlFor="sa-recovery">Recovery code</label>
              <input id="sa-recovery" name="recoveryCode" autoComplete="off" spellCheck={false} required value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} />
            </div>
            <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Sign in with recovery code'}</button>
            <button className="btn btn-ghost btn-block" type="button" onClick={() => { setError(null); setStage('mfa'); }}>Use the authenticator instead</button>
          </form>
        )}

        {stage === 'codes' && codes && (
          <section aria-labelledby="sa-codes-title">
            <h3 id="sa-codes-title">Save your recovery codes</h3>
            <p>These codes sign you in if you lose your authenticator. Each works once. They are shown only now, so store them somewhere safe before you continue.</p>
            <ol className="sa-codes">
              {codes.map((c) => <li key={c}><code>{c}</code></li>)}
            </ol>
            <label className="sa-check">
              <input type="checkbox" checked={savedCodes} onChange={(e) => setSavedCodes(e.target.checked)} />
              I have saved these recovery codes
            </label>
            <button
              className="btn btn-primary btn-block"
              type="button"
              disabled={!savedCodes}
              onClick={() => { setCodes(null); setSavedCodes(false); }}
            >
              Continue to the dashboard
            </button>
          </section>
        )}
      {unified && stage === 'password' && (
        <details>
          <summary>Need help signing in?</summary>
          <p>Contact your CampusBus service operator for administrator account help.</p>
        </details>
      )}
      {unified && stage === 'password' && <TryDemo />}
    </AuthForm>
  );
}
