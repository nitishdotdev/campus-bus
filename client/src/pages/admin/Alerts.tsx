import { useState } from 'react';
import { INCIDENT_LABELS, type IncidentType } from '@campusbus/shared';
import { useEmptyPageRecovery, AsyncStatus, Notice, PageHeader, errText, whenText, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { api } from '../../lib/api';
import { useOperationUpdates } from '../../lib/live';
import { useApiData } from '../../lib/useApiData';

interface IncidentRow {
  id: number;
  type: IncidentType;
  status: string;
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
  busCode: string;
  reportedBy: string;
}

type View = 'open' | 'resolved';

/** Incidents reported from driver devices, open and resolved. */
export function AlertsPage() {
  const [view, setView] = useState<View>('open');
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ items: IncidentRow[]; total: number }>(`/api/admin/incidents?status=${view}&limit=${PAGE_SIZE}&offset=${offset}`);
  useOperationUpdates('incidents', list.invalidate);
  useEmptyPageRecovery(list.data?.items.length, list.loading, list.error, offset, setOffset);
  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);

  const choose = (next: View) => {
    if (next === view) return;
    list.setData(null);
    setView(next);
    setOffset(0);
    setMsg(null);
  };

  const [resolving, setResolving] = useState<number | null>(null);
  const resolve = async (incident: IncidentRow) => {
    if (resolving !== null) return;
    setResolving(incident.id);
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/incidents/${incident.id}`, { status: 'resolved' });
      setMsg({ tone: 'success', text: `Incident ${incident.id} marked resolved.` });
      list.invalidate();
    } catch (err) {
      setMsg({ tone: 'error', text: errText(err) });
    } finally {
      setResolving(null);
    }
  };

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Alerts"
        actions={<button type="button" className="admin-btn" disabled={list.loading} onClick={list.reload}>Refresh</button>}
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <div className="admin-segmented" role="group" aria-label="Incident status">
        <button className="admin-btn" type="button" aria-pressed={view === 'open'} onClick={() => choose('open')}>
          Open
        </button>
        <button className="admin-btn" type="button" aria-pressed={view === 'resolved'} onClick={() => choose('resolved')}>
          Resolved
        </button>
      </div>

      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.items.length === 0}
      >
        {view === 'open' ? 'No open incidents.' : 'No resolved incidents yet.'}
      </AsyncStatus>

      {list.data && list.data.items.length > 0 && (
        <ul role="list" className="admin-incident-list" aria-label={view === 'open' ? 'Open incidents' : 'Resolved incidents'}>
          {list.data.items.map((i) => (
            <li key={i.id} className="admin-card">
              <p><strong>{INCIDENT_LABELS[i.type] ?? i.type}</strong> · Bus {i.busCode} · Reported by {i.reportedBy}</p>
              {i.note && <p>Note: {i.note}</p>}
              {view === 'open' ? (
                <p className="admin-muted">Reported <time dateTime={i.createdAt}>{whenText(i.createdAt)}</time></p>
              ) : (
                <p className="admin-muted">
                  Reported <time dateTime={i.createdAt}>{whenText(i.createdAt)}</time>, resolved{' '}
                  <time dateTime={i.resolvedAt ?? undefined}>{whenText(i.resolvedAt)}</time>
                </p>
              )}
              {view === 'open' && (
                <div className="admin-row-actions">
                  <button className="admin-btn admin-btn-primary" type="button" disabled={resolving !== null} onClick={() => void resolve(i)}>
                    {resolving === i.id ? 'Resolving…' : 'Mark resolved'}<span className="sr-only"> incident {i.id}</span>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.data && <Pager label="incidents" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}
    </div>
  );
}
