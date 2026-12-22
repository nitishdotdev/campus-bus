import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { api, ApiError } from '../../lib/api';
import { platformApi, type CollegeItem } from '../../lib/platform';
import { useOperationUpdates } from '../../lib/live';
import { usePlatformAuth } from '../../lib/platformAuth';
import { useGuard, type Pending } from '../../lib/platformGuard';
import { NewTransportRecord, EditPlatformRoute, type PlatformRoute } from './PlatformTransportForms';
import { Modal } from '../../components/platform/Modal';
import { ReauthDialog } from '../../components/platform/ReauthDialog';

const dictionaries = {
  routes: { label: 'Routes and schedules', filter: 'Route name or code', title: 'name', fields: [['code', 'Route'], ['status', 'Status'], ['schedules', 'Scheduled departures']] },
  trips: { label: 'Trips', filter: 'Trip status', title: 'bus', fields: [['route', 'Route'], ['driver', 'Driver'], ['status', 'Status'], ['startedAt', 'Started'], ['endedAt', 'Ended'], ['endReason', 'End reason'], ['plannedDeparture', 'Planned departure']] },
  assignments: { label: 'Assignments', filter: 'Assignment status', title: 'bus', fields: [['route', 'Route'], ['driver', 'Driver'], ['active', 'Active']] },
  incidents: { label: 'Incidents and emergency alerts', filter: 'Incident status', title: 'type', fields: [['status', 'Status'], ['bus', 'Bus'], ['reporter', 'Reported by'], ['createdAt', 'Reported'], ['note', 'Details'], ['resolver', 'Resolved by'], ['resolvedAt', 'Resolved']] },
  announcements: { label: 'Announcements', filter: 'Announcement title', title: 'title', fields: [['body', 'Message'], ['severity', 'Severity'], ['published', 'Published'], ['archivedAt', 'Archived'], ['createdAt', 'Created'], ['expiresAt', 'Expires']] },
  audit: { label: 'Audit log', filter: 'Action, entity or request ID', title: 'action', fields: [['actor', 'Actor'], ['entity', 'Entity'], ['entityId', 'Entity ID'], ['createdAt', 'Time']] }
} as const;

export type OperationsView = keyof typeof dictionaries;
type Cell = string | boolean | number | null | undefined;
type Row = { id: number; college?: string; meta?: Record<string, Cell> } & Record<string, Cell | Record<string, Cell>>;
type Page = { items: Row[]; hasMore: boolean; limit: number; offset: number };
type Operation = { target?: string; label: string; path: string; method: 'POST' | 'PATCH'; published?: boolean };

function valueText(key: string, value: Row[string]) {
  if (value === null || value === undefined) return '—';
  if (key.endsWith('At') && typeof value === 'string') return formatKolkataDateTime(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function operationFor(view: OperationsView, row: Row): Operation | undefined {
  if (view === 'trips' && row.status === 'active') return { label: 'End trip', path: `/trips/${row.id}/end`, method: 'POST' };
  if (view === 'assignments' && row.active) return { label: 'Release assignment', path: `/assignments/${row.id}/release`, method: 'POST' };
  if (view === 'incidents' && row.status === 'open') return { label: 'Resolve incident', path: `/incidents/${row.id}/resolve`, method: 'POST' };
  if (view === 'announcements' && !row.archivedAt) return {
    label: row.published ? 'Unpublish announcement' : 'Publish announcement',
    path: `/announcements/${row.id}`, method: 'PATCH', published: !row.published
  };
}

export function OperationsSection({ view }: { view: OperationsView }) {
  const { reportError } = usePlatformAuth();
  const display = dictionaries[view];
  const [colleges, setColleges] = useState<CollegeItem[]>([]);
  const [collegeId, setCollegeId] = useState('');
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('');
  const [filter, setFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [collegeError, setCollegeError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [routeId, setRouteId] = useState<number | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState('');
  const [opBusy, setOpBusy] = useState(false);
  const guard = useGuard(setPending);
  const reload = useCallback(() => setRefresh((n) => n + 1), []);
  useOperationUpdates(view === 'announcements' || view === 'incidents' ? view : view === 'audit' ? 'all' : 'transport', reload, true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const items: CollegeItem[] = [];
        let nextOffset = 0;
        for (;;) {
          const result = await platformApi.colleges({ limit: 100, offset: nextOffset });
          items.push(...result.items);
          nextOffset += result.items.length;
          if (!active || nextOffset >= result.total || !result.items.length) break;
        }
        if (active) setColleges(items);
      } catch (err) {
        if (active && !reportError(err)) setCollegeError('College filters could not be loaded.');
      }
    };
    void load();
    return () => { active = false; };
  }, [reportError]);

  useEffect(() => {
    let active = true;
    let busy = false;
    const controller = new AbortController();
    const params = new URLSearchParams({ offset: String(offset), filter });
    if (collegeId) params.set('collegeId', collegeId);
    if (view === 'audit' && outcome) params.set('outcome', outcome);
    async function load() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const result = await api<Page>('GET', `/api/super-admin/${view}?${params}`, undefined, controller.signal);
        if (active) { setPage(result); setError(''); }
      } catch (err) {
        if (active && !reportError(err)) setError(err instanceof ApiError ? err.message : 'The records could not be loaded.');
      } finally {
        busy = false;
      }
    }
    void load();
    const timer = setInterval(() => void load(), 15_000);
    document.addEventListener('visibilitychange', load);
    window.addEventListener('online', load);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('online', load);
    };
  }, [view, collegeId, filter, outcome, offset, refresh, reportError]);

  const waitingForPage = !!page && page.offset !== offset;
  const shownPage = waitingForPage ? null : page;

  async function execute(event: FormEvent) {
    event.preventDefault();
    if (!operation || opBusy) return;
    setOpBusy(true);
    setActionError('');
    try {
      await guard(async () => {
        await api(operation.method, `/api/super-admin${operation.path}`,
          operation.method === 'PATCH' ? { published: operation.published } : { reason: reason.trim() });
        setOperation(null);
        reload();
      }, setActionError);
    } finally {
      setOpBusy(false);
    }
  }

  return <section className="sa-platform-fleet" aria-labelledby="platform-operations-title">
    <div className="sa-section-head">
      <h1 id="platform-operations-title">{display.label}</h1>
      <div className="sa-actions">
        <button className="btn" onClick={reload}>Refresh</button>
        {view === 'announcements' && <button className="btn btn-primary" onClick={() => setCreating(true)}>New announcement</button>}
        {(view === 'routes' || view === 'assignments') && <button className="btn btn-primary" onClick={() => setCreating(true)}>
          {view === 'routes' ? 'Create route' : 'Create assignment'}
        </button>}
      </div>
    </div>
    <div className="sa-toolbar">
      <label className="field">College<select value={collegeId} onChange={(e) => { setPage(null); setCollegeId(e.target.value); setOffset(0); }}>
        <option value="">All colleges</option>
        {colleges.map((college) => <option key={college.id} value={college.id}>{college.name}</option>)}
      </select></label>
      {view === 'audit' && <label className="field">Outcome
        <select value={outcome} onChange={(e) => { setPage(null); setOutcome(e.target.value); setOffset(0); }}>
          <option value="">All events</option>
          <option value="refused">Refused</option>
          <option value="succeeded">Succeeded</option>
        </select>
      </label>}
      <form className="sa-search" onSubmit={(e) => {
        e.preventDefault();
        if (search === filter && offset === 0) reload();
        else { setPage(null); setFilter(search); setOffset(0); }
      }}>
        <label className="field">{display.filter}<input type="search" value={search} maxLength={80} onChange={(e) => setSearch(e.target.value)} /></label>
        <button className="btn">Search</button>
      </form>
    </div>
    {collegeError && <p className="alert alert-error" role="alert">{collegeError}</p>}
    {error && <p className="alert alert-error" role="alert">{error} {shownPage && 'Showing the last loaded records.'}</p>}
    {!shownPage && !error && <p role="status">Loading records…</p>}
    {shownPage?.items.length === 0 && <p>No records match these filters.</p>}
    <ul className="sa-college-list">
      {shownPage?.items.map((row) => {
        const action = operationFor(view, row);
        return <li className="card" key={row.id}>
          <div className="sa-section-head">
            <h3>{valueText(display.title, row[display.title])}</h3>
            {row.college && <span>{row.college}</span>}
          </div>
          <dl className="sa-record">
            {view === 'audit' && row.meta?.outcome && <div><dt>Outcome</dt><dd>{valueText('outcome', row.meta.outcome)}</dd></div>}
            {display.fields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{valueText(key, row[key])}</dd></div>)}
          </dl>
          {view === 'audit' && row.meta && typeof row.meta === 'object' && Object.keys(row.meta).length > 0 &&
            <details><summary>Audit details</summary><dl className="sa-record">
              {Object.entries(row.meta).map(([key, value]) => <div key={key}><dt>{key.replace(/([a-z])([A-Z])/g, '$1 $2')}</dt><dd>{valueText(key, value)}</dd></div>)}
            </dl></details>}
          {view === 'routes' && <button className="btn" onClick={() => setRouteId(row.id)}>View stops and schedule</button>}
          {action && <button className="btn" onClick={() => {
            setActionError('');
            setReason('');
            setOperation({ ...action, target: [row.college, valueText(display.title, row[display.title]), `#${row.id}`].filter(Boolean).join(' · ') });
          }}>{action.label}</button>}
        </li>;
      })}
    </ul>
    {page && (offset > 0 || page.offset > 0 || page.hasMore) &&
      <nav className="sa-pager" aria-label="Record pages" aria-busy={waitingForPage && !error}>
        <button className="btn" aria-disabled={offset === 0 || (waitingForPage && !error)} onClick={() => {
          if (offset > 0 && (!waitingForPage || error)) setOffset(offset - page.limit);
        }}>Previous</button>
        <span>Page {Math.floor(offset / page.limit) + 1}</span>
        <button className="btn" aria-disabled={waitingForPage || !page.hasMore} onClick={() => {
          if (!waitingForPage && page.hasMore) setOffset(offset + page.limit);
        }}>Next</button>
      </nav>}
    {routeId !== null && <RouteDetails routeId={routeId} guard={guard} onSave={reload} onClose={() => setRouteId(null)} />}
    {operation && <Modal title={operation.label} onClose={() => setOperation(null)}>
      <form className="sa-lifecycle" onSubmit={(e) => void execute(e)}>
        <p><strong>{operation.target}</strong></p>
        {operation.method === 'POST' && <label className="field">Reason<input minLength={3} maxLength={280} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        {actionError && <p className="alert alert-error" role="alert">{actionError}</p>}
        <button className="btn btn-primary" disabled={opBusy}>{opBusy ? 'Working…' : `Confirm ${operation.label.toLowerCase()}`}</button>
      </form>
    </Modal>}
    {creating && (view === 'routes' || view === 'assignments') && <NewTransportRecord kind={view} colleges={colleges.filter((college) => college.status === 'active')}
      guard={guard} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    {creating && view === 'announcements' && <CreateAnnouncement colleges={colleges.filter((college) => college.status === 'active')}
      guard={guard} onClose={() => setCreating(false)} onSave={() => { setCreating(false); reload(); }} />}
    {pending && <ReauthDialog onCancel={() => setPending(null)} onConfirmed={async () => {
      setPending(null);
      await guard(pending.run, pending.onError);
    }} />}
  </section>;
}

interface RouteDetailsResponse { route: PlatformRoute }
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function RouteDetails({ routeId, guard, onSave, onClose }: {
  routeId: number; guard: ReturnType<typeof useGuard>; onSave: () => void; onClose: () => void;
}) {
  const [data, setData] = useState<RouteDetailsResponse | null>(null);
  const [edit, setEdit] = useState<'route' | 'stops' | 'schedules' | null>(null);
  const [error, setError] = useState('');
  const { reportError } = usePlatformAuth();
  useEffect(() => {
    let active = true;
    void api<RouteDetailsResponse>('GET', `/api/super-admin/routes/${routeId}`)
      .then((result) => { if (active) setData(result); })
      .catch((err: unknown) => {
        if (active && !reportError(err)) setError(err instanceof ApiError ? err.message : 'Route details could not be loaded.');
      });
    return () => { active = false; };
  }, [routeId, reportError]);
  return <>
  <Modal title={data?.route.name ?? 'Route details'} onClose={onClose}>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {!error && !data && <p role="status">Loading route details…</p>}
    {data && <>
      <div className="sa-actions">
        <button className="btn" onClick={() => setEdit('route')}>Edit route</button>
        <button className="btn" onClick={() => setEdit('stops')}>Edit stops</button>
        <button className="btn" onClick={() => setEdit('schedules')}>Edit schedule</button>
      </div>
      <h3>Stops</h3>
      {data.route.stops.length > 0 ? <ol>{data.route.stops.map((stop) => <li key={stop.id}>{stop.name}</li>)}</ol> : <p>No stops recorded.</p>}
      <h3>Schedule (Asia/Kolkata)</h3>
      {data.route.schedules.length > 0 ? <ul>{data.route.schedules.map((schedule) => <li key={schedule.id}>
        {schedule.departureTime}{schedule.arrivalTime && `–${schedule.arrivalTime}`}
        {schedule.direction && ` · ${schedule.direction}`} · {schedule.days.map((day) => weekdays[day - 1]).join(', ')}
      </li>)}</ul> : <p>No scheduled departures recorded.</p>}
    </>}
  </Modal>
  {edit && data && <EditPlatformRoute route={data.route} edit={edit} guard={guard} onClose={() => setEdit(null)}
    onSaved={(route) => { setData({ route }); setEdit(null); onSave(); }} />}
  </>;
}

function CreateAnnouncement({ colleges, guard, onClose, onSave }: {
  colleges: CollegeItem[]; guard: ReturnType<typeof useGuard>; onClose: () => void; onSave: () => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const expires = String(form.get('expires') ?? '');
    const expiresAt = expires ? new Date(expires.replace(' ', 'T') + '+05:30') : undefined;
    if (expiresAt && !Number.isFinite(expiresAt.valueOf())) { setError('Choose a valid expiry date.'); return; }
    setBusy(true);
    setError('');
    try {
      await guard(async () => {
        await api('POST', '/api/super-admin/announcements', {
          collegeIds: selected, title: form.get('title'), body: form.get('body'), severity: form.get('severity'), expiresAt: expiresAt?.toISOString()
        });
        onSave();
      }, setError);
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="New announcement" onClose={onClose}>
    <form className="sa-lifecycle" onSubmit={(e) => void submit(e)}>
      <label className="field">Title<input name="title" required maxLength={120} /></label>
      <label className="field">Message<textarea name="body" required maxLength={2000} /></label>
      <label className="field">Severity<select name="severity"><option value="info">Information</option><option value="alert">Alert</option></select></label>
      <label className="field">Expires (Asia/Kolkata, optional)<input name="expires" type="datetime-local" /></label>
      <fieldset className="field">
        <legend>Active colleges</legend>
        <label><input type="checkbox" checked={colleges.length > 0 && selected.length === colleges.length}
          onChange={(e) => setSelected(e.target.checked ? colleges.map((college) => college.id) : [])} /> Select all active colleges</label>
        {colleges.map((college) => <label key={college.id}><input type="checkbox" checked={selected.includes(college.id)}
          onChange={(e) => setSelected(e.target.checked ? [...selected, college.id] : selected.filter((id) => id !== college.id))} /> {college.name}</label>)}
      </fieldset>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || !selected.length}>{busy ? 'Publishing…' : 'Publish announcement'}</button>
    </form>
  </Modal>;
}
