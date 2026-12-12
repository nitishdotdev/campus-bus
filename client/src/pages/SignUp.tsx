import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CollegeDirectory } from '../components/auth/CollegeDirectory';
import { AuthForm } from '../components/auth/AuthLayout';
import { PasswordField } from '../components/auth/PasswordField';
import { ApiError } from '../lib/api';
import { accountDestination, prefersTracking, studentAuthPath, useAuth } from '../lib/auth';

export function SignUp() {
  const { signUp } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tracking = prefersTracking(params);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [invitation, setInvitation] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('invitation') ?? '');
  const [inviteMode, setInviteMode] = useState(Boolean(invitation));
  const [collegeSlug, setCollegeSlug] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (busy) return;
    if (!inviteMode && !collegeSlug) { setError('Select your college or use a private invitation.'); return; }
    if (inviteMode && !/^[A-Za-z0-9_-]{43}$/.test(invitation.trim())) { setError('Enter your complete college invitation code.'); return; }
    if (password.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      await signUp(email, fullName, password, inviteMode ? { invitation: invitation.trim() } : { collegeSlug });
      navigate(accountDestination('student', false, tracking), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-up failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthForm title="Create student account" role="student">
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <form onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="fullName">Full name</label>
            <input id="fullName" name="fullName" autoComplete="name" required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {inviteMode ? <div className="field">
            <label htmlFor="invitation">College invitation code</label>
            <input id="invitation" name="invitation" autoComplete="off" required maxLength={43} value={invitation} onChange={(e) => setInvitation(e.target.value)} />
          </div> : <CollegeDirectory selected={collegeSlug} onSelect={setCollegeSlug} />}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setError(null); setCollegeSlug(''); setInviteMode(!inviteMode); }}>
            {inviteMode ? 'Search public colleges instead' : 'Use a private invitation instead'}
          </button>
          <PasswordField id="password" name="password" label="Password (10+ characters)" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="cb-auth-action" type="submit" disabled={busy || (!inviteMode && !collegeSlug)}>{busy ? 'Creating account…' : 'Create account'}</button>
        </form>
        <p className="fineprint">Students do not share their location. Already registered? <Link to={studentAuthPath('/signin?role=student', tracking)}>Sign in</Link>.</p>
    </AuthForm>
  );
}
