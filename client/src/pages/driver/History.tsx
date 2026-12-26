import { useIsDemo } from '../../lib/rolePath';
import { useState } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { useApiData } from '../../lib/useApiData';
import { formatDuration } from '../../components/driver/DriverParts';
import { PanelHead } from '../../components/driver/DriverParts';

export interface TripHistoryItem {
  id: number;
  status: 'active' | 'ended';
  source: 'production' | 'simulated';
  startedAt: string;
  endedAt: string | null;
  busCode: string;
  routeCode: string;
  routeName: string;
  nextStopIndex: number;
}

interface HistoryPage {
  items: TripHistoryItem[];
  total: number;
  limit: number;
  offset: number;
}

const PAGE_SIZE = 20;
type Filter = 'all' | 'active' | 'ended';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All trips' },
  { value: 'ended', label: 'Completed' },
  { value: 'active', label: 'In progress' }
];

/** Your own trips, newest first. Only the server's records are shown; no tracks are reconstructed. */
export function DriverHistoryPage() {
  const demo = useIsDemo();
  const [filter, setFilter] = useState<Filter>('all');
  const [offset, setOffset] = useState(0);
  const path = `/api/driver/trips?status=${filter}&limit=${PAGE_SIZE}&offset=${offset}`;
  const history = useApiData<HistoryPage>(path);
  const now = Date.now();
  const page = history.loading || history.error ? null : history.data;
  const from = page && page.total > 0 ? page.offset + 1 : 0;
  const to = page ? Math.min(page.offset + page.items.length, page.total) : 0;

  return (
    <section className="nb-page" aria-labelledby="history-title">
      <div className="nb-page-head">
        <div>
          <h1 id="history-title" className="nb-page-title">Trip History</h1>
          <p className="nb-muted">Review your completed and ongoing trips. All times in IST</p>
        </div>
      </div>

      <fieldset className="nb-filter">
        <legend>Show</legend>
        {FILTERS.map((f) => (
          <label key={f.value} className="nb-radio">
            <input
              type="radio"
              name="trip-filter"
              value={f.value}
              checked={filter === f.value}
              onChange={() => {
                setFilter(f.value);
                setOffset(0);
              }}
            />
            {f.label}
          </label>
        ))}
      </fieldset>

      {history.error && <p className="nb-alert nb-alert-error" role="alert">Trip history could not load: {history.error} <button type="button" className="nb-btn" onClick={history.reload}>Retry</button></p>}
      {history.loading && !page && <p className="nb-loading-line" role="status">Loading trips…</p>}
      {page && page.total === 0 && !history.loading && (
        <p className="nb-empty">{filter === 'all' ? 'No trips yet. Completed trips appear here after you end them.' : 'No trips match this filter.'}</p>
      )}

      {page && page.items.length > 0 && (
        <>
          <p className="nb-muted" role="status">Showing {from}–{to} of {page.total}</p>
          <ul className="nb-stack driver-history" aria-label="Trips">
            {page.items.map((t) => (
              <li key={t.id} className="nb-card nb-trip-row">
                <PanelHead tone={t.status === 'active' ? 'green' : 'sky'} icon="route" title={`${t.routeCode} · ${t.routeName}`} id={`trip-${t.id}`} right={<span className="nb-tag">{t.status === 'active' ? 'In progress' : 'Completed'}</span>} />
                <dl className="nb-kv-grid">
                  <div><dt>Bus</dt><dd>{t.busCode}</dd></div>
                  <div><dt>Started</dt><dd><time dateTime={t.startedAt}>{formatKolkataDateTime(t.startedAt)}</time></dd></div>
                  <div><dt>Ended</dt><dd>{t.endedAt ? <time dateTime={t.endedAt}>{formatKolkataDateTime(t.endedAt)}</time> : 'Still running'}</dd></div>
                  <div><dt>Duration</dt><dd>{formatDuration(t.startedAt, t.endedAt, now)}</dd></div>
                  <div><dt>GPS source</dt><dd>{demo ? 'Simulated in this tab' : t.source === 'simulated' ? 'Simulated (development only)' : 'Device GPS'}</dd></div>
                </dl>
                {t.status === 'ended' && t.source === 'production' && <TripChatArchive id={t.id} />}
              </li>
            ))}
          </ul>
          {page.total > PAGE_SIZE && <nav className="nb-pager" aria-label="Trip history pages">
            <button type="button" className="nb-btn" disabled={offset === 0 || history.loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </button>
            <button type="button" className="nb-btn" disabled={offset + PAGE_SIZE >= page.total || history.loading} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </button>
          </nav>}
        </>
      )}
    </section>
  );
}

function TripChatArchive({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState<number | null>(null);
  const { data, error, loading } = useApiData<{
    messages: { id: number; senderName: string; body: string; createdAt: string }[];
    nextBefore: number | null;
  }>(open ? `/api/chat/${id}/messages${before === null ? '' : `?before=${before}`}` : null);
  return (
    <details onToggle={(event) => { setOpen(event.currentTarget.open); if (!event.currentTarget.open) setBefore(null); }}>
      <summary>Read archived trip chat</summary>
      {open && <>
        {loading && <p role="status">Loading archive…</p>}
        {error && <p role="alert">{error}</p>}
        {data?.messages.length === 0 && <p>No retained messages.</p>}
        <ul className="nb-chat-messages">
          {!loading && !error && data?.messages.map((message) => <li key={message.id}>
            <strong>{message.senderName}</strong> · <time dateTime={message.createdAt}>{formatKolkataDateTime(message.createdAt)}</time>
            <p>{message.body}</p>
          </li>)}
        </ul>
        {!loading && !error && data?.nextBefore && <button className="nb-btn" type="button" onClick={() => setBefore(data.nextBefore)}>Older messages</button>}
        {before !== null && <button className="nb-btn" type="button" onClick={() => setBefore(null)}>Latest messages</button>}
      </>}
    </details>
  );
}
