import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CollegeDirectory } from '../components/auth/CollegeDirectory';
import { AuthForm } from '../components/auth/AuthLayout';
import { PasswordField } from '../components/auth/PasswordField';
import { TryDemo } from '../components/demo/TryDemo';
import { ApiError } from '../lib/api';
import { accountDestination, prefersTracking, studentAuthPath, useAuth } from '../lib/auth';

type JoinMethod = 'invitation' | 'college';
type FieldName = 'fullName' | 'email' | 'invitation' | 'college' | 'password' | 'terms';
type FieldErrors = Partial<Record<FieldName, string>>;

const FIELD_ORDER: FieldName[] = ['fullName', 'email', 'invitation', 'college', 'password', 'terms'];
const FIELD_IDS: Record<FieldName, string> = {
  fullName: 'fullName', email: 'email', invitation: 'invitation', college: 'college-selection', password: 'password', terms: 'terms'
};
const INVITATION_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 10;
/** Server error codes that map onto a specific field. Anything else is shown once, above the form. */
const FIELD_FOR_SERVER_CODE: Record<string, FieldName> = {
  EMAIL_TAKEN: 'email',
  INVALID_INVITATION: 'invitation',
  COLLEGE_UNAVAILABLE: 'college',
  INVITATION_REQUIRED: 'college'
};

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? <p id={id} className="field-error">{message}</p> : null;
}

export function SignUp() {
  const { signUp } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tracking = prefersTracking(params);
  const prefilledInvitation = new URLSearchParams(window.location.hash.slice(1)).get('invitation') ?? '';
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [method, setMethod] = useState<JoinMethod>(prefilledInvitation ? 'invitation' : 'college');
  const [invitation, setInvitation] = useState(prefilledInvitation);
  const focusInvitation = useRef(false);
  const [collegeSlug, setCollegeSlug] = useState('');
  const [password, setPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref blocks a second submit in the same tick, before React re-renders with busy = true.
  const inFlight = useRef(false);

  function chooseMethod(next: JoinMethod) {
    // The two joining methods are mutually exclusive: switching clears the other method's value.
    setMethod(next);
    if (next === 'invitation') setCollegeSlug('');
    else setInvitation('');
    setErrors(current => ({ ...current, invitation: undefined, college: undefined }));
  }

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    if (!fullName.trim()) found.fullName = 'Enter your full name.';
    if (!EMAIL_PATTERN.test(email.trim()) || email.trim().length > 254) found.email = 'Enter a valid email address.';
    if (method === 'invitation') {
      if (!INVITATION_PATTERN.test(invitation.trim())) found.invitation = 'Enter your complete college invitation code.';
    } else if (!collegeSlug) {
      found.college = 'Select your college.';
    }
    if (password.length < PASSWORD_MIN_LENGTH) found.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
    if (!acceptedTerms) found.terms = 'Accept the Terms of Service and Privacy Policy to continue.';
    return found;
  }

  function focusFirstInvalid(found: FieldErrors) {
    const first = FIELD_ORDER.find(name => found[name]);
    if (first) document.getElementById(FIELD_IDS[first])?.focus();
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    setFormError(null);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) { focusFirstInvalid(found); return; }
    inFlight.current = true;
    const submittedMethod = method;
    setBusy(true);
    try {
      const enrollment = submittedMethod === 'invitation' ? { invitation: invitation.trim() } : { collegeSlug };
      await signUp(email.trim(), fullName.trim(), password, enrollment);
      navigate(accountDestination('student', false, tracking), { replace: true });
    } catch (err) {
      const field = err instanceof ApiError ? FIELD_FOR_SERVER_CODE[err.code] : undefined;
      // A college or invitation error is shown beside its field only while that method's field is on screen.
      const fieldOnScreen = field === 'invitation' ? submittedMethod === 'invitation'
        : field === 'college' ? submittedMethod === 'college'
          : true;
      if (err instanceof ApiError && field && fieldOnScreen) {
        const next: FieldErrors = { [field]: err.message };
        setErrors(next);
        focusFirstInvalid(next);
      } else {
        setFormError(err instanceof ApiError ? err.message : 'Sign-up failed. Try again.');
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const collegeSubmitDisabled = method === 'college' && !collegeSlug;

  return (
    <AuthForm title="Create student account" role="student">
      {formError && <p className="alert alert-error" role="alert">{formError}</p>}
      <form onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="fullName">Full name</label>
          <input id="fullName" name="fullName" autoComplete="name" required maxLength={120} value={fullName}
            aria-invalid={Boolean(errors.fullName)} aria-describedby={errors.fullName ? 'fullName-error' : undefined}
            onChange={(e) => setFullName(e.target.value)} />
          <FieldError id="fullName-error" message={errors.fullName} />
        </div>

        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required maxLength={254} value={email}
            aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'email-error' : undefined}
            onChange={(e) => setEmail(e.target.value)} />
          <FieldError id="email-error" message={errors.email} />
        </div>

        <fieldset className="field join-method">
          <legend>How do you join your college?</legend>
          <label className="choice">
            <input type="radio" name="joinMethod" value="invitation" checked={method === 'invitation'} disabled={busy} onChange={() => chooseMethod('invitation')} />
            <span>I have an invitation code</span>
          </label>
          <label className="choice">
            <input type="radio" name="joinMethod" value="college" checked={method === 'college'} disabled={busy} onChange={() => chooseMethod('college')} />
            <span>Select my college</span>
          </label>
        </fieldset>

        {method === 'invitation' ? (
          <div className="field">
            <label htmlFor="invitation">College invitation code</label>
            <input ref={input => {
              if (input && focusInvitation.current) {
                focusInvitation.current = false;
                input.focus();
              }
            }} id="invitation" name="invitation" autoComplete="off" required maxLength={43} value={invitation}
              aria-invalid={Boolean(errors.invitation)} aria-describedby={errors.invitation ? 'invitation-error' : undefined}
              onChange={(e) => setInvitation(e.target.value)} />
            <p className="fineprint">Your invitation identifies your college. You do not need to select it.</p>
            <FieldError id="invitation-error" message={errors.invitation} />
          </div>
        ) : (
          <CollegeDirectory selected={collegeSlug} onSelect={setCollegeSlug} selectionError={errors.college} onUseInvitation={() => {
            focusInvitation.current = true;
            chooseMethod('invitation');
          }} />
        )}

        <PasswordField id="password" name="password" label={`Password (${PASSWORD_MIN_LENGTH}+ characters)`} autoComplete="new-password" required
          minLength={PASSWORD_MIN_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)}
          aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'password-error' : undefined} />
        <FieldError id="password-error" message={errors.password} />

        <div className="field">
          <label className="choice">
            <input id="terms" type="checkbox" checked={acceptedTerms} onChange={(e) => setAcceptedTerms(e.target.checked)}
              aria-invalid={Boolean(errors.terms)} aria-describedby={errors.terms ? 'terms-error' : undefined} />
            <span>I agree to the <Link to="/terms">Terms of Service</Link> and <Link to="/privacy">Privacy Policy</Link>.</span>
          </label>
          <FieldError id="terms-error" message={errors.terms} />
        </div>

        <button className="cb-auth-action" type="submit" disabled={busy || collegeSubmitDisabled} aria-busy={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="fineprint">Already have an account? <Link to={studentAuthPath('/signin?role=student', tracking)}>Log in</Link>.</p>
      <TryDemo />
    </AuthForm>
  );
}
