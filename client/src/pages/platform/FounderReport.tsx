import { useState } from 'react';
import { api } from '../../lib/api';
import type { FounderAnalytics } from '../../lib/founderAnalytics';
import { formatFounderReport } from '../../lib/founderReport';

type ScheduledReport =
  | { status: 'off' | 'unavailable' | 'pending' }
  | { status: 'available'; scheduledAt: string; snapshot: FounderAnalytics };

export function FounderReport({ data }: { data: FounderAnalytics }) {
  const [copyStatus, setCopyStatus] = useState('');
  const [scheduled, setScheduled] = useState<ScheduledReport>();
  const [scheduledMessage, setScheduledMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const report = formatFounderReport(data);

  async function loadScheduled() {
    setLoading(true);
    setScheduled(undefined);
    setScheduledMessage('');
    try {
      const result = await api<ScheduledReport>('GET', '/api/super-admin/analytics/scheduled-report');
      setScheduled(result);
      if (result.status === 'off') setScheduledMessage('Private report scheduling is off.');
      if (result.status === 'pending') setScheduledMessage('No scheduled window yet.');
      if (result.status === 'unavailable') setScheduledMessage('Scheduling needs verified test-account exclusions.');
    } catch {
      setScheduledMessage('Could not load the scheduled report. Try again.');
    } finally {
      setLoading(false);
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(report);
      setCopyStatus('Private report copied.');
    } catch {
      setCopyStatus('Could not copy automatically. Select and copy the report text below.');
    }
  }

  return <section className="card" aria-labelledby="founder-report-title">
    <h2 id="founder-report-title" className="card-title">Founder report</h2>
    <p>Use the date range above to prepare a private snapshot. It isn’t sent or scheduled.</p>
    <details>
      <summary>View report</summary>
      <label className="field">
        Report text
        <textarea readOnly rows={9} value={report} />
      </label>
      <button className="btn" type="button" onClick={() => void copyReport()}>Copy private report</button>
      <p role="status">{copyStatus}</p>
    </details>
    <details>
      <summary>Scheduled report</summary>
      <p>The latest seven closed IST days are available once the API records the scheduled cutoff. Nothing is sent outside Super Admin.</p>
      <button className="btn" type="button" disabled={loading} onClick={() => void loadScheduled()}>
        {loading ? 'Loading report…' : 'Load latest scheduled report'}
      </button>
      {scheduledMessage && <p role="status">{scheduledMessage}</p>}
      {scheduled?.status === 'available' && <>
        <p>Closed through {scheduled.snapshot.range.end} IST. Recalculated at request time.</p>
        <label className="field">
          Scheduled report text
          <textarea readOnly rows={9} value={formatFounderReport(scheduled.snapshot)} />
        </label>
      </>}
    </details>
  </section>;
}
