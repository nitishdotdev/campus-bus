import { useEffect, useState } from 'react';
import { INACTIVITY_WARNING_MS, usePlatformAuth } from '../../lib/platformAuth';
import { Modal } from './Modal';

/**
 * Warns the operator shortly before the server ends an inactive platform session. Staying signed in is an explicit
 * action. Closing the dialog also counts as continued use, because the operator dismissed it while present.
 */
export function SessionTimeoutDialog() {
  const { status, deadlines, extendSession } = usePlatformAuth();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (status !== 'signedIn') return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [status]);

  if (status !== 'signedIn' || !deadlines) return null;
  const remaining = deadlines.idleAt - now;
  if (remaining > INACTIVITY_WARNING_MS) return null;

  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, '0');

  return (
    <Modal title="Still there?" onClose={() => void extendSession()}>
      <p>
        Your platform session ends after 15 minutes without activity. Stay signed in to keep working.
      </p>
      <p>
        Time left: <strong>{minutes}:{rest}</strong>
      </p>
      <div className="sa-actions">
        <button type="button" className="btn btn-primary" onClick={() => void extendSession()} autoFocus>
          Stay signed in
        </button>
      </div>
    </Modal>
  );
}
