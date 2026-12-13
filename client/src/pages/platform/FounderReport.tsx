import { useState } from 'react';
import type { FounderAnalytics } from '../../lib/founderAnalytics';
import { formatFounderReport } from '../../lib/founderReport';

export function FounderReport({ data }: { data: FounderAnalytics }) {
  const [copyStatus, setCopyStatus] = useState('');
  const report = formatFounderReport(data);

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
  </section>;
}
