import { useState } from 'react';

/**
 * Shows an administrator-issued temporary password exactly once. It is never stored in
 * the browser; closing the panel discards it from the screen and from component state.
 */
export function TemporaryPasswordPanel({ name, password, onClose }: { name: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <section className="card card-warn" aria-labelledby="temp-pass-heading">
      <h2 id="temp-pass-heading">Temporary password for {name}</h2>
      <p>
        Give this to the user in person or through a trusted channel. It is shown once. The user must choose a new password at
        sign-in, and their existing sessions have ended.
      </p>
      <p><code className="secret" data-testid="temporary-password">{password}</code></p>
      <div className="cta-row">
        <button className="btn" type="button" onClick={copy}>Copy password</button>
        <button className="btn btn-primary" type="button" onClick={onClose}>I have passed it on. Close.</button>
      </div>
      <p role="status" className="fineprint">
        {copied === 'ok' ? 'Copied.' : copied === 'failed' ? 'Copying is not available here. Select the password and copy it manually.' : ''}
      </p>
    </section>
  );
}
