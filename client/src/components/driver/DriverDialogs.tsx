import { useIsDemo } from '../../lib/rolePath';
import { useState, type FormEvent } from 'react';
import { INCIDENT_LABELS, INCIDENT_TYPES, type IncidentType } from '@campusbus/shared';
import { ApiError, api } from '../../lib/api';
import { Dialog } from './Dialog';
import { useDriver, type DialogKind } from './DriverLayout';

export function DriverDialogs({ kind, onClose }: { kind: DialogKind; onClose: () => void }) {
  switch (kind) {
    case 'end':
      return <EndTripDialog onClose={onClose} />;
    case 'issue':
      return <ReportIssueDialog onClose={onClose} />;
  }
}

function EndTripDialog({ onClose }: { onClose: () => void }) {
  const { trip, busy, endTrip } = useDriver();
  const [failed, setFailed] = useState(false);
  const confirm = async () => {
    setFailed(false);
    if (await endTrip()) onClose();
    else setFailed(true);
  };
  return (
    <Dialog titleId="end-trip-title" title="End this trip?" onClose={onClose}>
      <div className="nb-dialog-body">
        <p>
          Ending the trip stops location sharing and marks it completed for students and admins.
          {trip ? ' It cannot be restarted; start a new trip afterwards if the bus runs again.' : ''}
        </p>
        {failed && <p role="alert" className="nb-alert nb-alert-error">The trip could not be ended. Location sharing stays active until the end request succeeds.</p>}
        <div className="nb-dialog-actions">
          <button type="button" className="nb-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="nb-btn nb-btn-danger" onClick={confirm} disabled={busy || !trip}>
            {busy ? 'Ending…' : 'Confirm end trip'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Report Issue. Uses the existing incident endpoint, which notifies the transport office only. */
function ReportIssueDialog({ onClose }: { onClose: () => void }) {
  const { trip, data } = useDriver();
  const demo = useIsDemo();
  const [type, setType] = useState<IncidentType>('BREAKDOWN');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const hasBus = Boolean(data?.assignment);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await api('POST', '/api/driver/incidents', { type, note: note.trim() || undefined });
      setNote('');
      setStatus({ tone: 'ok', text: demo ? 'Saved in the Admin demo. No real report was sent.' : 'Report sent to the transport office. This does not contact emergency services.' });
    } catch (err) {
      setStatus({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not send the report.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog titleId="issue-title" title="Report Issue" onClose={onClose}>
      <form onSubmit={onSubmit} className="nb-dialog-body nb-form">
        {!hasBus && <p className="nb-alert nb-alert-warn" role="status">You have no bus assigned, so this report cannot be linked to a bus.</p>}
        <p className="nb-muted">
          {hasBus
            ? trip
              ? `Linked to ${data?.assignment?.busCode} and the active trip.`
              : `Linked to ${data?.assignment?.busCode}. No trip is active.`
            : ''}
        </p>
        {demo && <p className="nb-muted">This report stays in the demo. Do not enter personal information.</p>}
        <fieldset className="nb-fieldset">
          <legend>Category</legend>
          <div className="nb-radio-grid">
            {INCIDENT_TYPES.map((t) => (
              <label key={t} className="nb-radio">
                <input type="radio" name="incident-type" value={t} checked={type === t} onChange={() => setType(t)} disabled={busy} />
                {INCIDENT_LABELS[t]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="nb-field">
          <label htmlFor="issue-note">Short description (optional, 500 characters)</label>
          <textarea id="issue-note" maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
        </div>
        {status && (
          <p className={`nb-alert ${status.tone === 'ok' ? 'nb-alert-info' : 'nb-alert-error'}`} role={status.tone === 'ok' ? 'status' : 'alert'}>
            {status.text}
          </p>
        )}
        <div className="nb-dialog-actions">
          <button type="button" className="nb-btn" onClick={onClose}>Close</button>
          <button type="submit" className="nb-btn nb-btn-danger" disabled={busy || !hasBus || status?.tone === 'ok'}>
            {busy ? 'Sending…' : demo ? 'Save demo report' : 'Send report'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
