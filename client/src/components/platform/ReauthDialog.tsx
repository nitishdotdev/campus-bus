import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';
import { platformApi } from '../../lib/platform';
import { usePlatformAuth } from '../../lib/platformAuth';
import { Modal } from './Modal';

export function ReauthDialog({ onConfirmed, onCancel, children }: { onConfirmed: () => Promise<void>; onCancel: () => void; children?: ReactNode }) {
  const { reportError } = usePlatformAuth();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A second submit while one confirmation is in flight is ignored, so the pending operation runs once.
  const inFlight = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await platformApi.reauth(password, code.trim());
      setPassword('');
      setCode('');
      await onConfirmed();
    } catch (err) {
      if (reportError(err)) return;
      setCode('');
      setError(err instanceof ApiError ? err.message : 'Confirmation failed. Try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal title="Confirm it is you" onClose={onCancel}>
      {children}
      <p>This change needs your password and a current code from your authenticator app.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <form onSubmit={submit} noValidate aria-label="Confirm identity">
        <div className="field">
          <label htmlFor="sa-reauth-password">Password</label>
          <input id="sa-reauth-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="sa-reauth-code">Authenticator code</label>
          <input id="sa-reauth-code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Confirming…' : 'Confirm'}</button>
      </form>
    </Modal>
  );
}
