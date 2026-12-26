import { ConfirmDialog, PageHeader, AsyncStatus } from '../../components/admin/adminShared';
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
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, setPending] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  async function resolve(id: number, hide: boolean) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api('PATCH', `/api/admin/chat-reports/${id}`, { hide });
      setNotice({ text: hide ? 'Message hidden.' : 'Report dismissed.' });
      list.reload();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : 'Could not resolve the report.', error: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="admin-page admin-management">
      <PageHeader
        title="Chat reports"
        lead="Review flagged messages before hiding them from a trip chat."
        actions={<button className="admin-btn" type="button" disabled={list.loading} onClick={() => list.reload()}>{list.loading ? 'Refreshing…' : 'Refresh'}</button>}
      />
      <AsyncStatus loading={list.loading} error={list.error} empty={list.data?.reports.length === 0}>No open reports.</AsyncStatus>
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <ul className="admin-incident-list" role="list">
        {list.data?.reports.map((report) => (
          <li className="admin-card" key={`${report.messageId}:${report.reporterId}`}>
            <blockquote>{report.body}</blockquote>
            <p>{report.reason}</p>
            <button className="admin-btn" type="button" disabled={busy} onClick={() => void resolve(report.messageId, false)}>Dismiss report</button>
            <button className="admin-btn admin-btn-danger" type="button" disabled={busy} onClick={() => setPending(report)}>Hide message</button>
          </li>
        ))}
      </ul>
      {pending && <ConfirmDialog
        title="Hide this message?"
        message={<><blockquote>{pending.body}</blockquote>This hides the message from everyone in this trip chat.</>}
        danger
        confirmLabel="Hide message"
        onCancel={() => setPending(null)}
        onConfirm={() => { setPending(null); void resolve(pending.messageId, true); }}
      />}
    </section>
  );
}
