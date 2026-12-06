import { useState } from 'react';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

interface Report {
  messageId: number;
  reporterId: number;
  body: string;
  reason: string;
}

export function ChatReports() {
  const list = useApiData<{ reports: Report[] }>('/api/admin/chat-reports');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function resolve(id: number, hide: boolean) {
    setBusy(true);
    setNotice('');
    try {
      await api('PATCH', `/api/admin/chat-reports/${id}`, { hide });
      setNotice(hide ? 'Message hidden.' : 'Report dismissed.');
      list.reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not resolve the report.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="admin-page">
      <h1>Chat reports</h1>
      {list.loading && <p role="status">Loading reports…</p>}
      {list.error && <p role="alert">{list.error}</p>}
      {notice && <p role="status">{notice}</p>}
      {list.data?.reports.length === 0 && <p>No open reports.</p>}
      <ul>
        {list.data?.reports.map((report) => (
          <li key={`${report.messageId}:${report.reporterId}`}>
            <blockquote>{report.body}</blockquote>
            <p>{report.reason}</p>
            <button className="nb-btn" type="button" disabled={busy} onClick={() => void resolve(report.messageId, true)}>Hide message</button>
            <button className="nb-btn" type="button" disabled={busy} onClick={() => void resolve(report.messageId, false)}>Dismiss report</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
