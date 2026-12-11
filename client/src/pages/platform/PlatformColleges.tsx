import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import {
  platformApi,
  type CollegeDetail,
  type CollegeItem,
  type CollegeStatus,
  type LifecycleAction,
  type LifecycleBody
} from '../../lib/platform';
import { usePlatformAuth } from '../../lib/platformAuth';
import { Modal } from '../../components/platform/Modal';

const PAGE_SIZE = 20;
const STATUS_LABEL: Record<CollegeStatus, string> = { active: 'Active', suspended: 'Suspended', archived: 'Archived' };
const ACTION_LABEL: Record<LifecycleAction, string> = {
  suspend: 'Suspend',
  reactivate: 'Reactivate',
  archive: 'Archive',
  unarchive: 'Unarchive'
};
const ACTIONS_BY_STATUS: Record<CollegeStatus, LifecycleAction[]> = {
  active: ['suspend', 'archive'],
  suspended: ['reactivate', 'archive'],
  archived: ['unarchive']
};

interface Pending {
  run: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * Runs a high-impact action. A session that expired ends the platform session. A REAUTH_REQUIRED answer
 * opens the step-up dialog, and the same action runs again once the operator has confirmed.
 */
function useGuard(setPending: (p: Pending | null) => void) {
  const { reportError } = usePlatformAuth();
  // Only one sensitive action may be in flight. A second call while one is running is ignored, so a double click
  // or a repeated confirmation cannot execute the same administrative mutation twice.
  const inFlight = useRef(false);
  return useCallback(
    async (run: () => Promise<void>, onError: (message: string) => void) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        await run();
      } catch (err) {
        if (reportError(err)) return;
        if (err instanceof ApiError && err.code === 'REAUTH_REQUIRED') {
          setPending({ run, onError });
          return;
        }
        onError(err instanceof ApiError ? err.message : 'That did not work. Try again.');
      } finally {
        inFlight.current = false;
      }
    },
    [reportError, setPending]
  );
}

export function CollegesSection() {
  const { reportError } = usePlatformAuth();
  const [status, setStatus] = useState<CollegeStatus | ''>('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<CollegeItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const guard = useGuard(setPending);

  useEffect(() => {
    let active = true;
    setItems(null);
    platformApi
      .colleges({ status, q: query, limit: PAGE_SIZE, offset })
      .then((r) => {
        if (!active) return;
        setItems(r.items);
        setTotal(r.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active || reportError(err)) return;
        setError(err instanceof ApiError ? err.message : 'Colleges could not be loaded.');
      });
    return () => { active = false; };
  }, [status, query, offset, reloadKey, reportError]);

  function applySearch(e: FormEvent) {
    e.preventDefault();
    setOffset(0);
    setQuery(search.trim());
  }

  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const page = Math.floor(offset / PAGE_SIZE);

  return (
    <section aria-labelledby="sa-colleges-title" className="sa-colleges">
      <div className="sa-section-head">
        <h2 id="sa-colleges-title">Colleges</h2>
        <button type="button" className="btn btn-primary" onClick={() => setCreating((v) => !v)} aria-expanded={creating}>
          {creating ? 'Close new college' : 'New college'}
        </button>
      </div>

      {creating && (
        <CreateCollegeForm
          guard={guard}
          onCreated={() => { setCreating(false); setReloadKey((k) => k + 1); }}
        />
      )}

      <div className="sa-toolbar">
        <form onSubmit={applySearch} className="sa-search" role="search">
          <div className="field">
            <label htmlFor="sa-college-search">Search by name or slug</label>
            <input id="sa-college-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="btn" type="submit">Search</button>
        </form>
        <div className="field">
          <label htmlFor="sa-college-status">Status</label>
          <select id="sa-college-status" value={status} onChange={(e) => { setOffset(0); setStatus(e.target.value as CollegeStatus | ''); }}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="archived">Archived</option>
          </select>
        </div>
      </div>

      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {!error && items === null && <p className="page-loading" role="status">Loading colleges…</p>}
      {items && items.length === 0 && <p className="card muted">No colleges match these filters.</p>}

      {items && items.length > 0 && (
        <ul className="sa-college-list" aria-label="Colleges">
          {items.map((col) => (
            <li key={col.id} className="card sa-college">
              <div>
                <strong>{col.name}</strong> <span className="muted">({col.slug})</span>
                <div className="sa-college-meta">
                  <span className={`badge sa-status sa-status-${col.status}`}>{STATUS_LABEL[col.status]}</span>
                  <span>{col.memberCount} members</span>
                  <span>{col.busCount} buses</span>
                  <span>{col.activeTrips} running trips</span>
                </div>
                {col.statusReason && <p className="muted">Reason: {col.statusReason}</p>}
              </div>
              <button type="button" className="btn" onClick={() => setSelected(col.id)} aria-label={`Manage ${col.name}`}>Manage</button>
            </li>
          ))}
        </ul>
      )}

      {total > PAGE_SIZE && (
        <nav className="sa-pager" aria-label="College pages">
          <button type="button" className="btn" disabled={page === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</button>
          <span>Page {page + 1} of {lastPage + 1}</span>
          <button type="button" className="btn" disabled={page >= lastPage} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </nav>
      )}

      {selected !== null && (
        <CollegeDialog
          collegeId={selected}
          guard={guard}
          onClose={() => setSelected(null)}
          onChanged={() => setReloadKey((k) => k + 1)}
        />
      )}

      {pending && (
        <ReauthDialog
          onCancel={() => setPending(null)}
          onConfirmed={async () => {
            const retry = pending;
            setPending(null);
            await guard(retry.run, retry.onError);
          }}
        />
      )}
    </section>
  );
}

function CreateCollegeForm({ guard, onCreated }: { guard: ReturnType<typeof useGuard>; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    await guard(async () => {
      await platformApi.createCollege({ name: name.trim(), slug: slug.trim() });
      onCreated();
    }, (message) => setError(message));
    setBusy(false);
  }

  return (
    <form className="card sa-create" onSubmit={submit} noValidate aria-label="New college">
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <div className="field">
        <label htmlFor="sa-new-name">College name</label>
        <input id="sa-new-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sa-new-slug">Slug (lowercase letters, digits and hyphens)</label>
        <input id="sa-new-slug" required minLength={3} maxLength={60} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug} onChange={(e) => setSlug(e.target.value)} />
      </div>
      <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create college'}</button>
    </form>
  );
}

function CollegeDialog({
  collegeId,
  guard,
  onClose,
  onChanged
}: {
  collegeId: number;
  guard: ReturnType<typeof useGuard>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<CollegeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<LifecycleAction | null>(null);
  const [reason, setReason] = useState('');
  const [endTrips, setEndTrips] = useState(false);
  const [ackIncidents, setAckIncidents] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = await platformApi.college(collegeId);
    setDetail(d);
    return d;
  }, [collegeId]);

  useEffect(() => {
    load().catch((err: unknown) => setError(err instanceof ApiError ? err.message : 'College details could not be loaded.'));
  }, [load]);

  async function run(action: LifecycleAction) {
    const body: LifecycleBody = { action };
    const closes = action === 'suspend' || action === 'archive';
    if (closes) {
      body.reason = reason.trim();
      if (detail && detail.counts.activeTrips > 0) body.endActiveTrips = endTrips;
      if (detail && detail.counts.openIncidents > 0) body.acknowledgeOpenIncidents = ackIncidents;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    await guard(async () => {
      const result = await platformApi.lifecycle(collegeId, body);
      setDetail(result);
      setForm(null);
      setReason('');
      setEndTrips(false);
      setAckIncidents(false);
      setNotice(`${ACTION_LABEL[action]} done. Ended trips: ${result.effects.endedTrips}. Released assignments: ${result.effects.releasedAssignments}. Revoked sessions: ${result.effects.revokedSessions}.`);
      onChanged();
    }, (message) => setError(message));
    setBusy(false);
  }

  const college = detail?.college;
  const counts = detail?.counts;

  return (
    <Modal title={college ? `Manage ${college.name}` : 'Manage college'} onClose={onClose}>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {notice && <p className="alert" role="status">{notice}</p>}
      {!detail && !error && <p className="page-loading" role="status">Loading…</p>}

      {detail && college && counts && (
        <>
          <p>
            <span className={`badge sa-status sa-status-${college.status}`}>{STATUS_LABEL[college.status]}</span>{' '}
            <span className="muted">Slug {college.slug}</span>
          </p>
          {college.statusReason && <p>Current reason: {college.statusReason}</p>}
          <dl className="sa-counts">
            <div><dt>Members</dt><dd>{counts.members}</dd></div>
            <div><dt>Drivers</dt><dd>{counts.drivers}</dd></div>
            <div><dt>Buses</dt><dd>{counts.buses}</dd></div>
            <div><dt>Running trips</dt><dd>{counts.activeTrips}</dd></div>
            <div><dt>Open incidents</dt><dd>{counts.openIncidents}</dd></div>
          </dl>

          {counts.openIncidents > 0 && (
            <p className="alert alert-warn" role="note">
              {counts.openIncidents} emergency incident(s) are unresolved. They stay on record and remain visible to platform operators.
            </p>
          )}

          <h3>Actions</h3>
          <div className="sa-actions">
            {ACTIONS_BY_STATUS[college.status].map((action) => {
              const closes = action === 'suspend' || action === 'archive';
              return (
                <button
                  key={action}
                  type="button"
                  className={`btn${closes ? ' btn-danger' : ' btn-primary'}`}
                  disabled={busy}
                  aria-expanded={closes ? form === action : undefined}
                  onClick={() => (closes ? setForm(form === action ? null : action) : void run(action))}
                >
                  {ACTION_LABEL[action]}
                </button>
              );
            })}
          </div>

          {form && (
            <form
              className="card sa-lifecycle"
              aria-label={`${ACTION_LABEL[form]} college`}
              onSubmit={(e) => { e.preventDefault(); void run(form); }}
              noValidate
            >
              <p>
                {form === 'suspend'
                  ? 'Suspending blocks every user of this college, including drivers mid-trip. Platform operators keep access.'
                  : 'Archiving closes this college to its users. It can be unarchived to suspended, then reactivated.'}
              </p>
              <div className="field">
                <label htmlFor="sa-lifecycle-reason">Reason (shown to operators in the history)</label>
                <textarea id="sa-lifecycle-reason" required minLength={3} maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              {counts.activeTrips > 0 && (
                <label className="sa-check">
                  <input type="checkbox" checked={endTrips} onChange={(e) => setEndTrips(e.target.checked)} />
                  End the {counts.activeTrips} running trip(s) now. They are recorded as ended by administration, not as completed journeys.
                </label>
              )}
              {counts.openIncidents > 0 && (
                <label className="sa-check">
                  <input type="checkbox" checked={ackIncidents} onChange={(e) => setAckIncidents(e.target.checked)} />
                  I have reviewed the {counts.openIncidents} unresolved emergency incident(s).
                </label>
              )}
              <div className="sa-actions">
                <button
                  className="btn btn-danger"
                  type="submit"
                  disabled={busy || reason.trim().length < 3 || (counts.activeTrips > 0 && !endTrips) || (counts.openIncidents > 0 && !ackIncidents)}
                >
                  Confirm {ACTION_LABEL[form].toLowerCase()}
                </button>
                <button className="btn btn-ghost" type="button" onClick={() => setForm(null)}>Cancel</button>
              </div>
            </form>
          )}

          <h3>History</h3>
          {detail.history.length === 0 ? (
            <p className="muted">No status changes yet.</p>
          ) : (
            <ol className="sa-history">
              {detail.history.map((h, i) => (
                <li key={`${h.at}-${i}`}>
                  <code>{h.action}</code> <span className="muted">{new Date(h.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                  {h.reason && <span> · {h.reason}</span>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Modal>
  );
}

function ReauthDialog({ onConfirmed, onCancel }: { onConfirmed: () => Promise<void>; onCancel: () => void }) {
  const { reportError } = usePlatformAuth();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A second submit while one confirmation is in flight is ignored, so the pending operation runs once.
  const inFlight = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await platformApi.reauth(password, code.trim());
      setPassword('');
      setCode('');
      await onConfirmed();
    } catch (err) {
      if (reportError(err)) return;
      setCode('');
      setError(err instanceof ApiError ? err.message : 'Confirmation failed. Try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal title="Confirm it is you" onClose={onCancel}>
      <p>This change needs your password and a current code from your authenticator app.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <form onSubmit={submit} noValidate aria-label="Confirm identity">
        <div className="field">
          <label htmlFor="sa-reauth-password">Password</label>
          <input id="sa-reauth-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="sa-reauth-code">Authenticator code</label>
          <input id="sa-reauth-code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Confirming…' : 'Confirm'}</button>
      </form>
    </Modal>
  );
}
