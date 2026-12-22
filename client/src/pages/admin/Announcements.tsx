import { useCallback, useRef, useState, type FormEvent } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useEmptyPageRecovery, AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, failureText, useFocusTarget, whenText, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { api } from '../../lib/api';
import { useOperationUpdates } from '../../lib/live';
import { useApiData } from '../../lib/useApiData';

interface AnnouncementRow {
  id: number;
  title: string;
  body: string;
  severity: string;
  published: boolean;
  platformIssued: boolean;
  createdAt: string;
  expiresAt: string | null;
}

/** Post announcements and show or hide them. Students and drivers see every published announcement. */
export function AnnouncementsPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('new-announcement', searchParams.get('new') === '1' || location.hash === '#new-announcement');

  const [offset, setOffset] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [pendingArchive, setPendingArchive] = useState<AnnouncementRow | null>(null);
  const cancelArchive = useCallback(() => setPendingArchive(null), []);
  const list = useApiData<{ items: AnnouncementRow[]; total: number }>(`/api/admin/announcements?limit=${PAGE_SIZE}&offset=${offset}&archived=${showArchived ? 1 : 0}`);
  useOperationUpdates('announcements', list.invalidate);
  useEmptyPageRecovery(list.data?.items.length, list.loading, list.error, offset, setOffset);
  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [severity, setSeverity] = useState<'info' | 'alert'>('info');

  const [expiry, setExpiry] = useState('');
  const [posting, setPosting] = useState(false);
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const rowBusyRef = useRef(false);
  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (posting) return;
    setPosting(true);
    setMsg(null);
    try {
      const expiryMs = expiry ? Date.parse(expiry + '+05:30') : null;
      if (expiryMs !== null && !(expiryMs > Date.now())) {
        setMsg({ tone: 'error', text: 'Choose an expiry in the future (IST).' });
        return;
      }
      await api('POST', '/api/admin/announcements', {
        title: title.trim(), body: body.trim(), severity,
        expiresAt: expiryMs !== null ? new Date(expiryMs).toISOString() : undefined
      });
      setExpiry('');
      setTitle('');
      setBody('');
      setSeverity('info');
      setMsg({ tone: 'success', text: 'Announcement posted and published.' });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setPosting(false);
    }
  };

  const togglePublish = async (a: AnnouncementRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(a.id);
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/announcements/${a.id}`, { published: !a.published });
      setMsg({ tone: 'success', text: a.published ? `"${a.title}" is hidden.` : `"${a.title}" is published.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const archiveAnnouncement = async (a: AnnouncementRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(a.id);
    setMsg(null);
    try {
      await api('DELETE', `/api/admin/announcements/${a.id}`);
      setMsg({ tone: 'success', text: `"${a.title}" deleted. It can be restored from Deleted announcements.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const restoreAnnouncement = async (a: AnnouncementRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(a.id);
    setMsg(null);
    try {
      await api('POST', `/api/admin/announcements/${a.id}/restore`);
      setMsg({ tone: 'success', text: `"${a.title}" restored.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Announcements"
        lead="Published messages reach all students and drivers in your college."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <section className="admin-card" aria-labelledby="new-announcement-heading">
        <h2 id="new-announcement-heading">New announcement</h2>
        <form id="new-announcement" className="admin-form" aria-label="New announcement" onSubmit={post}>
          <div className="admin-field">
            <label htmlFor="ann-title">Title (120 characters at most)</label>
            <input id="ann-title" disabled={posting} required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="ann-body">Message (2000 characters at most)</label>
            <textarea id="ann-body" disabled={posting} required maxLength={2000} rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="ann-severity">Severity</label>
            <select id="ann-severity" disabled={posting} value={severity} onChange={(e) => setSeverity(e.target.value as 'info' | 'alert')}>
              <option value="info">Info</option>
              <option value="alert">Alert</option>
            </select>
            <span className="admin-muted">Alert adds a visual flag only. It does not send an emergency broadcast.</span>
          </div>
          <label className="admin-field">Expires at (IST, optional)
            <input type="datetime-local" disabled={posting} value={expiry} onChange={e => setExpiry(e.target.value)} />
          </label>
          <div className="admin-row-actions">
            <button className="admin-btn admin-btn-primary" type="submit" disabled={posting}>{posting ? 'Publishing…' : 'Post announcement'}</button>
          </div>
        </form>
      </section>

      <p>
        <button className="admin-btn" type="button" aria-pressed={showArchived} onClick={() => { list.setData(null); setShowArchived((v) => !v); setOffset(0); }}>
          {showArchived ? 'Show live announcements' : 'Show deleted announcements'}
        </button>
      </p>
      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.items.length === 0}
      >
        {showArchived ? 'No deleted announcements.' : 'No announcements yet. Post the first one above.'}
      </AsyncStatus>

      {list.data && list.data.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Announcements, scroll sideways for more columns">
          <table className="admin-table">
            <caption>Announcements</caption>
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Severity</th>
                <th scope="col">State</th>
                <th scope="col">Created</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((a) => (
                <tr key={a.id}>
                  <th scope="row">
                    {a.title}
                    <p className="admin-muted">{a.body}</p>
                  </th>
                  <td>{a.severity === 'alert' ? 'Alert' : 'Info'}</td>
                  <td>
                    <span className="admin-badge">{a.expiresAt && Date.parse(a.expiresAt) <= Date.now() ? 'Expired' : a.published ? 'Published' : 'Hidden'}</span>
                    {a.expiresAt && <p className="admin-muted">Expiry · {whenText(a.expiresAt)} IST</p>}
                  </td>
                  <td>{whenText(a.createdAt)}</td>
                  <td>
                    {a.platformIssued ? (
                      <span className="admin-muted">Managed by the platform team</span>
                    ) : showArchived ? (
                      <button className="admin-btn" type="button" disabled={rowBusy !== null} onClick={() => void restoreAnnouncement(a)}>
                        Restore<span className="sr-only"> {a.title}</span>
                      </button>
                    ) : (
                      <>
                        {(!a.expiresAt || Date.parse(a.expiresAt) > Date.now()) && <button className="admin-btn" type="button" disabled={rowBusy !== null} onClick={() => void togglePublish(a)}>
                          {a.published ? 'Hide' : 'Publish'}<span className="sr-only"> {a.title}</span>
                        </button>}
                        <button className="admin-btn admin-btn-danger" type="button" disabled={rowBusy !== null} onClick={() => setPendingArchive(a)}>
                          Delete<span className="sr-only"> {a.title}</span>
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pendingArchive && (
        <ConfirmDialog
          title="Delete this announcement?"
          message="It is removed from students' and drivers' views and from this list. The record and audit trail are kept, and you can restore it from Deleted announcements."
          confirmLabel="Delete announcement"
          danger
          onCancel={cancelArchive}
          onConfirm={() => {
            const target = pendingArchive;
            setPendingArchive(null);
            void archiveAnnouncement(target);
          }}
        />
      )}
      {list.data && <Pager label="announcements" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}

      <Unsupported title="Target an audience">
        Every announcement goes to students and drivers. Audience targeting is not available.
      </Unsupported>
      <Unsupported title="Emergency broadcast">
        There is no emergency system. Alert severity is only a visual flag. Use your campus's emergency procedure for urgent matters.
      </Unsupported>
    </div>
  );
}
