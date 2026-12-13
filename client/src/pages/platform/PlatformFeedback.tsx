import { useEffect, useRef, useState } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { feedbackApi, feedbackError, feedbackLabels, type FeedbackFilter, type FeedbackPage, type FeedbackStatus } from '../../lib/feedback';
import { usePlatformAuth } from '../../lib/platformAuth';
import '../../components/feedback.css';

type Query = { filter: FeedbackFilter; offset: number };
type Result = { query: Query; page: FeedbackPage } | { query: Query; error: string };
const MAX_OFFSET = 10_000;

export function PlatformFeedback() {
  const { reportError } = usePlatformAuth();
  const [query, setQuery] = useState<Query>({ filter: 'open', offset: 0 });
  const [result, setResult] = useState<Result | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; message: string } | null>(null);
  const pending = useRef(false);
  const current = result?.query === query ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void feedbackApi.inbox(query.filter, query.offset, controller.signal).then((page) => {
        if (!controller.signal.aborted) setResult({ query, page });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted && !reportError(error)) setResult({ query, error: feedbackError(error, 'Could not load feedback.') });
      });
    });
    return () => controller.abort();
  }, [query, reportError]);

  async function update(id: number, status: FeedbackStatus) {
    if (pending.current) return;
    pending.current = true;
    setSaving(id);
    setNotice(null);
    try {
      await feedbackApi.setStatus(id, status);
      setNotice({ error: false, message: status === 'resolved' ? 'Feedback resolved.' : 'Feedback reopened.' });
      setQuery({ ...query });
    } catch (error) {
      if (!reportError(error)) setNotice({ error: true, message: feedbackError(error, 'Could not update the feedback status.') });
    } finally {
      pending.current = false;
      setSaving(null);
    }
  }

  const page = current && 'page' in current ? current.page : null;
  const nextOffset = (page?.offset ?? 0) + (page?.limit ?? 20);
  return (
    <section aria-labelledby="platform-feedback-title" className="sa-feedback">
      <header className="sa-section-head"><h1 id="platform-feedback-title">Feedback inbox</h1></header>
      <p>Product feedback is separate from transport incidents. Message text is displayed as submitted.</p>
      <div className="sa-feedback-controls">
        <label className="field">Feedback status
          <select value={query.filter} onChange={(event) => {
            const filter = event.currentTarget.value as FeedbackFilter;
            setNotice(null);
            setQuery({ filter, offset: 0 });
          }} disabled={saving !== null}>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="all">All statuses</option>
          </select>
        </label>
        <button className="btn" type="button" onClick={() => setQuery({ ...query })} disabled={!current || saving !== null}>Refresh</button>
      </div>
      {notice && <p className={notice.error ? 'alert alert-error' : 'alert'} role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
      {!current && <p role="status" className="page-loading">Loading product feedback…</p>}
      {current && 'error' in current && <p role="alert" className="alert alert-error">
        {current.error} <button type="button" className="btn" onClick={() => setQuery({ ...query })}>Retry inbox</button>
      </p>}
      {page && page.items.length === 0 && <p role="status">No feedback in this view.</p>}
      {page && page.items.length > 0 && <ul className="sa-feedback-list" aria-label="Feedback entries">
        {page.items.map((item) => <li key={item.id} className="card sa-feedback-card">
          <h2 className="card-title">{feedbackLabels[item.category]} · #{item.id}</h2>
          <p className="sa-feedback-meta">
            <strong>{item.status === 'open' ? 'Open' : 'Resolved'}</strong>
            <time dateTime={item.createdAt}>{formatKolkataDateTime(item.createdAt)} IST</time>
            {item.rating !== null && <span>Rating: {item.rating}/5</span>}
          </p>
          <p className="sa-feedback-message">{item.message}</p>
          <button className="btn" type="button" disabled={saving !== null}
            onClick={() => void update(item.id, item.status === 'open' ? 'resolved' : 'open')}
            aria-label={item.status === 'open' ? `Resolve feedback #${item.id}` : `Reopen feedback #${item.id}`}>
            {saving === item.id ? 'Saving…' : item.status === 'open' ? 'Resolve' : 'Reopen'}
          </button>
        </li>)}
      </ul>}
      {page && (page.offset > 0 || page.total > page.limit) && <nav className="sa-pager sa-feedback-page" aria-label="Feedback pages">
        <button className="btn" type="button" disabled={!page.offset || saving !== null}
          onClick={() => { setNotice(null); setQuery({ ...query, offset: Math.max(0, page.offset - page.limit) }); }}>Previous page</button>
        <span>{page.items.length ? page.offset + 1 : 0}–{page.offset + page.items.length} of {page.total}</span>
        <button className="btn" type="button" disabled={nextOffset >= page.total || nextOffset > MAX_OFFSET || saving !== null}
          onClick={() => { setNotice(null); setQuery({ ...query, offset: nextOffset }); }}>Next page</button>
      </nav>}
    </section>
  );
}
