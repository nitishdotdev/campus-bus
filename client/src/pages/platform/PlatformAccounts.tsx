import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import {
  platformApi,
  type AccountDetail,
  type AccountItem,
  type AccountQuery,
  type AccountRole,
  type AccountStatus,
  type CollegeItem,
  type CreatedAdministrator
} from '../../lib/platform';
import { usePlatformAuth } from '../../lib/platformAuth';
import { useGuard, type Pending } from '../../lib/platformGuard';
import { Modal } from '../../components/platform/Modal';
import { ReauthDialog } from '../../components/platform/ReauthDialog';

const PAGE_SIZE = 20;
const ROLE_LABEL: Record<AccountRole, string> = { student: 'Student', driver: 'Driver', admin: 'College admin' };
const STATUS_LABEL: Record<AccountStatus, string> = { active: 'Active', disabled: 'Suspended' };
const ACTION_LABEL: Record<string, string> = {
  'college.created': 'College created',
  'college.suspended': 'College suspended',
  'college.reactivated': 'College reactivated',
  'college.archived': 'College archived',
  'college.unarchived': 'College unarchived',
  'college.public_enrollment_enabled': 'Public enrollment opened',
  'college.public_enrollment_disabled': 'Public enrollment closed',
  'platform.admin_created': 'Administrator created',
  'platform.user_suspended': 'Suspended',
  'platform.user_reactivated': 'Reactivated',
  'platform.password_link_requested': 'Password link requested',
  'account.password_reset': 'Password reset',
  'account.password_setup': 'Password set up',
  'account.recovery_email_verified': 'Recovery email verified',
  'platform.user_sessions_revoked': 'Sessions revoked',
  'platform.sessions_revoked': 'Platform sessions revoked',
  'platform.switched_to_college': 'Switched to College Admin',
  'platform.route_created': 'Route created',
  'platform.route_updated': 'Route updated',
  'platform.route_stops_replaced': 'Route stops replaced',
  'platform.route_schedules_replaced': 'Route schedule replaced',
  'platform.assignment_created': 'Assignment created',
  'platform.assignment_released': 'Assignment released',
  'platform.trip_ended': 'Trip ended',
  'platform.incident_resolved': 'Incident resolved',
  'platform.announcement_published': 'Announcement published',
  'platform.announcement_visibility_changed': 'Announcement visibility changed',
  'platform.recovery_code_used': 'Recovery code used',
  'platform.recovery_codes_regenerated': 'Recovery codes regenerated',
  'platform.mfa_failed': 'Platform sign-in failed',
  'platform.step_up_failed': 'Identity confirmation failed',
  'platform.enrollment_refused': 'Authenticator enrollment refused',
  'user.disabled': 'Suspended by a college administrator',
  'user.active': 'Reactivated by a college administrator',
  'user.temporary_password_issued': 'Temporary password issued by a college administrator',
  'driver.created': 'Driver account created',
  'platform.mfa_verified': 'Platform sign-in verified',
  'platform.mfa_enrolled': 'Authenticator enrolled',
  'platform.reauthenticated': 'Identity confirmed'
};

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action.replace(/^(platform|college)\./, '').replace(/_/g, ' ');
}

export function AccountsSection() {
  const { reportError } = usePlatformAuth();
  const [role, setRole] = useState<AccountRole | ''>('');
  const [collegeId, setCollegeId] = useState<number | ''>('');
  const [status, setStatus] = useState<AccountStatus | ''>('');
  const [platform, setPlatform] = useState<'granted' | 'none' | ''>('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<AccountItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [colleges, setColleges] = useState<CollegeItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const guard = useGuard(setPending);

  // Colleges populate the filter and the creation form. Archived colleges are listed for filtering only.
  useEffect(() => {
    let active = true;
    const loadColleges = async () => {
      try {
        const all: CollegeItem[] = [];
        let nextOffset = 0;
        for (;;) {
          const r = await platformApi.colleges({ limit: 100, offset: nextOffset });
          all.push(...r.items);
          nextOffset += r.items.length;
          if (!active || nextOffset >= r.total || !r.items.length) break;
        }
        if (active) setColleges(all);
      } catch (err: unknown) {
        if (active && !reportError(err)) setError(err instanceof ApiError ? err.message : 'Colleges could not be loaded.');
      }
    };
    void loadColleges();
    return () => { active = false; };
  }, [reportError]);

  useEffect(() => {
    let active = true;
    setItems(null);
    const params: AccountQuery = { role, collegeId, status, platform, q: query, limit: PAGE_SIZE, offset };
    platformApi
      .users(params)
      .then((r) => {
        if (!active) return;
        setItems(r.items);
        setTotal(r.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active || reportError(err)) return;
        setError(err instanceof ApiError ? err.message : 'Accounts could not be loaded.');
      });
    return () => { active = false; };
  }, [role, collegeId, status, platform, query, offset, reloadKey, reportError]);

  function applySearch(e: FormEvent) {
    e.preventDefault();
    setOffset(0);
    setQuery(search.trim());
  }

  function changeFilter(apply: () => void) {
    setOffset(0);
    apply();
  }

  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const page = Math.floor(offset / PAGE_SIZE);

  return (
    <section aria-labelledby="sa-accounts-title" className="sa-colleges">
      <div className="sa-section-head">
        <h1 id="sa-accounts-title">Accounts</h1>
        <button type="button" className="btn btn-primary" onClick={() => setCreating((v) => !v)} aria-expanded={creating}>
          {creating ? 'Close new administrator' : 'New college administrator'}
        </button>
      </div>

      {creating && (
        <CreateAdministratorForm
          colleges={colleges}
          guard={guard}
          onCreated={() => setReloadKey((k) => k + 1)}
          onClose={() => setCreating(false)}
        />
      )}

      <div className="sa-toolbar">
        <form onSubmit={applySearch} className="sa-search" role="search">
          <div className="field">
            <label htmlFor="sa-account-search">Search by name or email</label>
            <input id="sa-account-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="btn" type="submit">Search</button>
        </form>
        <div className="field">
          <label htmlFor="sa-account-role">Role</label>
          <select id="sa-account-role" value={role} onChange={(e) => changeFilter(() => setRole(e.target.value as AccountRole | ''))}>
            <option value="">All roles</option>
            <option value="student">Students</option>
            <option value="driver">Drivers</option>
            <option value="admin">College admins</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="sa-account-college">College</label>
          <select id="sa-account-college" value={collegeId} onChange={(e) => changeFilter(() => setCollegeId(e.target.value ? Number(e.target.value) : ''))}>
            <option value="">All colleges</option>
            {colleges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="sa-account-status">Status</label>
          <select id="sa-account-status" value={status} onChange={(e) => changeFilter(() => setStatus(e.target.value as AccountStatus | ''))}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="disabled">Suspended</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="sa-account-platform">Platform access</label>
          <select id="sa-account-platform" value={platform} onChange={(e) => changeFilter(() => setPlatform(e.target.value as 'granted' | 'none' | ''))}>
            <option value="">Everyone</option>
            <option value="granted">Platform operators</option>
            <option value="none">Not platform operators</option>
          </select>
        </div>
      </div>

      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {!error && items === null && <p className="page-loading" role="status">Loading accounts…</p>}
      {items && items.length === 0 && <p className="card muted">No accounts match these filters.</p>}

      {items && items.length > 0 && (
        <ul className="sa-college-list" aria-label="Accounts">
          {items.map((acc) => (
            <li key={acc.id} className="card sa-college">
              <div>
                <strong>{acc.fullName}</strong> <span className="muted">({acc.email})</span>
                <div className="sa-college-meta">
                  <span className="badge">{ROLE_LABEL[acc.role]}</span>
                  <span className={`badge sa-status sa-status-${acc.status === 'active' ? 'active' : 'suspended'}`}>{STATUS_LABEL[acc.status]}</span>
                  <span>{acc.college.name}</span>
                  {acc.platformAccess && <span className="badge">Platform operator</span>}
                  {acc.mustChangePassword && <span className="muted">Must change password</span>}
                  <span className="muted">{acc.openSessions} open session{acc.openSessions === 1 ? '' : 's'}</span>
                </div>
              </div>
              <button type="button" className="btn" onClick={() => setSelected(acc.id)} aria-label={`Manage ${acc.fullName}`}>Manage</button>
            </li>
          ))}
        </ul>
      )}

      {total > PAGE_SIZE && (
        <nav className="sa-pager" aria-label="Account pages">
          <button type="button" className="btn" disabled={page === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</button>
          <span>Page {page + 1} of {lastPage + 1}</span>
          <button type="button" className="btn" disabled={page >= lastPage} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </nav>
      )}

      {receipt && <p role="status" className="alert">{receipt}</p>}
      {selected !== null && (
        <AccountDialog
          colleges={colleges}
          onTransferred={(message) => {
            setReceipt(message);
            setSelected(null);
            setReloadKey((k) => k + 1);
          }}
          accountId={selected}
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

function CreateAdministratorForm({
  colleges,
  guard,
  onCreated,
  onClose
}: {
  colleges: CollegeItem[];
  guard: ReturnType<typeof useGuard>;
  onCreated: () => void;
  onClose: () => void;
}) {
  const active = colleges.filter((c) => c.status === 'active');
  const [collegeId, setCollegeId] = useState<number | ''>(active[0]?.id ?? '');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<CreatedAdministrator | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (collegeId === '') {
      setError('Choose an active college.');
      return;
    }
    setBusy(true);
    setError(null);
    await guard(async () => {
      const result = await platformApi.createAdministrator({ collegeId: Number(collegeId), email: email.trim(), fullName: fullName.trim() });
      setIssued(result);
      setFullName('');
      setEmail('');
      onCreated();
    }, (message) => setError(message));
    setBusy(false);
  }

  if (issued) {
    return (
      <div className="card sa-create" role="status">
        <h3 className="card-title">Administrator created</h3>
        <p>
          A setup link was sent to {issued.user.email}. {issued.user.fullName} can sign in to {issued.user.collegeName}
          after choosing a password.
        </p>
        <button type="button" className="btn btn-primary" onClick={() => { setIssued(null); onClose(); }}>Done</button>
      </div>
    );
  }

  return (
    <form className="card sa-create" onSubmit={submit} noValidate aria-label="New college administrator">
      <p className="muted">Platform operators are created by the operator command line, never here.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <div className="field">
        <label htmlFor="sa-admin-college">College</label>
        <select id="sa-admin-college" required value={collegeId} onChange={(e) => setCollegeId(e.target.value ? Number(e.target.value) : '')}>
          {active.length === 0 && <option value="">No active college</option>}
          {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="sa-admin-name">Full name</label>
        <input id="sa-admin-name" required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sa-admin-email">Email</label>
        <input id="sa-admin-email" type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <button className="btn btn-primary" type="submit" disabled={busy || active.length === 0}>{busy ? 'Creating…' : 'Create administrator'}</button>
    </form>
  );
}

function AccountDialog({
  colleges, onTransferred,
  accountId,
  guard,
  onClose,
  onChanged
}: {
  colleges: CollegeItem[];
  onTransferred: (message: string) => void;
  accountId: number;
  guard: ReturnType<typeof useGuard>;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user: me, reportError } = usePlatformAuth();
  const [detail, setDetail] = useState<AccountDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<'suspend' | 'reactivate' | 'reset' | 'revoke' | 'transfer' | null>(null);
  const [reason, setReason] = useState('');
  const [activeTrips, setActiveTrips] = useState(0);
  const [endTrips, setEndTrips] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = await platformApi.account(accountId);
    setDetail(d);
    return d;
  }, [accountId]);

  useEffect(() => {
    let active = true;
    platformApi.account(accountId)
      .then((d) => { if (active) setDetail(d); })
      .catch((err: unknown) => {
        if (!active || reportError(err)) return;
        setError(err instanceof ApiError ? err.message : 'Account details could not be loaded.');
      });
    return () => { active = false; };
  }, [accountId, reportError]);

  const isSelf = me?.id === accountId;
  const protectedAccount = detail?.platform.granted ?? false;
  const locked = isSelf || protectedAccount;

  function openForm(next: typeof form) {
    setForm(form === next ? null : next);
    setReason('');
    setEndTrips(false);
    setActiveTrips(0);
    setError(null);
    setNotice(null);
  }

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    await guard(async () => {
      const message = await action();
      await load();
      setNotice(message);
      setForm(null);
      setReason('');
      setEndTrips(false);
      setActiveTrips(0);
      onChanged();
    }, (message) => setError(message));
    setBusy(false);
  }

  function suspendOrReactivate(next: AccountStatus) {
    const body = next === 'disabled'
      ? { status: next, reason: reason.trim(), ...(endTrips ? { endActiveTrips: true } : {}) }
      : { status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) };
    void run(async () => {
      try {
        const r = await platformApi.setAccountStatus(accountId, body);
        return next === 'disabled'
          ? `Suspended. Revoked sessions: ${r.effects.revokedSessions}. Ended trips: ${r.effects.endedTrips}. Released assignments: ${r.effects.releasedAssignments}.`
          : 'Account reactivated. Earlier sessions and ended trips are not restored.';
      } catch (err) {
        // A running trip needs an explicit decision. The dialog asks for it, then sends the action again.
        if (err instanceof ApiError && err.code === 'ACTIVE_TRIPS') {
          const count = (err.details as { activeTrips?: number } | undefined)?.activeTrips ?? 1;
          setActiveTrips(count);
          setEndTrips(false);
          throw new ApiError(err.status, err.code, `${count} trip(s) are running. Confirm below that they should end.`);
        }
        throw err;
      }
    });
  }

  return (
    <Modal title={detail ? `Account: ${detail.account.fullName}` : 'Account'} onClose={onClose}>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {notice && <p className="alert" role="status">{notice}</p>}
      {!detail && !error && <p className="page-loading" role="status">Loading…</p>}

      {detail && (
        <>
          <p>
            <span className="badge">{ROLE_LABEL[detail.account.role]}</span>{' '}
            <span className={`badge sa-status sa-status-${detail.account.status === 'active' ? 'active' : 'suspended'}`}>{STATUS_LABEL[detail.account.status]}</span>{' '}
            <span className="muted">{detail.account.email}</span>
          </p>
          {protectedAccount && (
            <p className="alert" role="note">This account holds platform access. Its status and password can be changed only by the platform operator from the command line.</p>
          )}
          {isSelf && (
            <p className="alert" role="note">This is your own account. Changes to your own status, password and sessions are not available here.</p>
          )}
          <dl className="sa-counts">
            <div><dt>College</dt><dd>{detail.account.college.name}</dd></div>
            <div><dt>College sessions</dt><dd>{detail.sessions.collegeSessions}</dd></div>
            <div><dt>Platform sessions</dt><dd>{detail.sessions.platformSessions}</dd></div>
            <div><dt>Authenticator</dt><dd>{detail.platform.granted ? (detail.platform.mfaEnrolled ? 'Enrolled' : 'Not enrolled') : 'Not applicable'}</dd></div>
          </dl>
          <p className="muted">
            Created {new Date(detail.account.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.
            {detail.account.mustChangePassword ? ' Password setup or a password change is required.' : ''}
          </p>

          {!locked && (
            <div className="sa-actions" role="group" aria-label="Account actions">
              {detail.account.status === 'active' ? (
                <button type="button" className="btn" aria-expanded={form === 'suspend'} onClick={() => openForm('suspend')}>Suspend account</button>
              ) : (
                <button type="button" className="btn" aria-expanded={form === 'reactivate'} onClick={() => openForm('reactivate')}>Reactivate account</button>
              )}
              {detail.account.status === 'active' && detail.account.role !== 'admin' && (
                <button type="button" className="btn" aria-expanded={form === 'transfer'} onClick={() => openForm('transfer')}>Transfer college</button>
              )}
              <button type="button" className="btn" aria-expanded={form === 'reset'} onClick={() => openForm('reset')}>Reset password</button>
              <button type="button" className="btn" aria-expanded={form === 'revoke'} onClick={() => openForm('revoke')}>Sign out all sessions</button>
            </div>
          )}

          {form === 'transfer' && (
            <form className="card sa-lifecycle" aria-label="Transfer college" onSubmit={async (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const collegeId = Number(data.get('destination'));
              const email = String(data.get('email')).trim();
              const destination = colleges.find((c) => c.id === collegeId);
              if (!destination) return;
              setBusy(true);
              setError(null);
              await guard(async () => {
                const result = await platformApi.transferMembership(accountId, {
                  collegeId, email, reason: reason.trim(), endActiveTrips: endTrips
                });
                onTransferred(`${detail.account.fullName} transferred to ${destination.name}. Sessions revoked: ${result.revokedSessions}. Trips ended: ${result.endedTrips}.`);
              }, setError);
              setBusy(false);
            }}>
              <p>History stays at {detail.account.college.name}. This signs the member out and removes assignments. They keep their password.</p>
              <div className="field">
                <label htmlFor="destination">Destination college</label>
                <select id="destination" name="destination" required defaultValue="">
                  <option value="">Choose a college</option>
                  {colleges.filter((c) => c.status === 'active' && c.id !== detail.account.college.id)
                    .map((c) => <option key={c.id} value={c.id}>{c.name} ({c.slug})</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="transfer-email">Confirm verified email</label>
                <input id="transfer-email" type="email" name="email" autoComplete="off" required />
              </div>
              <div className="field">
                <label htmlFor="transfer-reason">Reason for transfer</label>
                <input id="transfer-reason" required minLength={3} maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              {detail.account.role === 'driver' && (
                <label><input type="checkbox" checked={endTrips} onChange={(e) => setEndTrips(e.target.checked)} /> End any active trips</label>
              )}
              <button className="btn btn-primary" disabled={busy || reason.trim().length < 3}>Confirm transfer</button>
            </form>
          )}

          {form === 'suspend' && (
            <form className="card sa-lifecycle" noValidate aria-label="Suspend account" onSubmit={(e) => { e.preventDefault(); suspendOrReactivate('disabled'); }}>
              <div className="field">
                <label htmlFor="sa-acc-reason">Reason for suspension (3 to 280 characters)</label>
                <input id="sa-acc-reason" required minLength={3} maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              {activeTrips > 0 && (
                <label className="sa-check">
                  <input type="checkbox" checked={endTrips} onChange={(e) => setEndTrips(e.target.checked)} />
                  <span>End the {activeTrips} running trip(s) now. They are recorded as administrative endings, not completed journeys.</span>
                </label>
              )}
              <button className="btn btn-primary" type="submit" disabled={busy || reason.trim().length < 3 || (activeTrips > 0 && !endTrips)}>
                {busy ? 'Working…' : 'Confirm suspension'}
              </button>
            </form>
          )}

          {form === 'reactivate' && (
            <form className="card sa-lifecycle" noValidate aria-label="Reactivate account" onSubmit={(e) => { e.preventDefault(); suspendOrReactivate('active'); }}>
              <p className="muted">Reactivation restores sign-in only. Earlier sessions and ended trips stay ended.</p>
              <div className="field">
                <label htmlFor="sa-acc-reason">Note (optional)</label>
                <input id="sa-acc-reason" maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Working…' : 'Confirm reactivation'}</button>
            </form>
          )}

          {form === 'reset' && (
            <form
              className="card sa-lifecycle"
              noValidate
              aria-label="Reset password"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await platformApi.resetAccountPassword(accountId, { reason: reason.trim() });
                  return 'A single-use password link was sent to the account owner.';
                });
              }}
            >
              <p className="muted">The link expires after 30 minutes. Current sessions end when the owner changes the password.</p>
              <div className="field">
                <label htmlFor="sa-acc-reason">Reason (3 to 280 characters)</label>
                <input id="sa-acc-reason" required minLength={3} maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy || reason.trim().length < 3}>{busy ? 'Working…' : 'Send password link'}</button>
            </form>
          )}

          {form === 'revoke' && (
            <form
              className="card sa-lifecycle"
              noValidate
              aria-label="Sign out all sessions"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const r = await platformApi.revokeAccountSessions(accountId, reason.trim() ? { reason: reason.trim() } : {});
                  return `Signed out ${r.revokedSessions} session(s).`;
                });
              }}
            >
              <div className="field">
                <label htmlFor="sa-acc-reason">Note (optional)</label>
                <input id="sa-acc-reason" maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'Working…' : 'Sign out all sessions'}</button>
            </form>
          )}

          <h3>History</h3>
          {detail.activity.length === 0 ? (
            <p className="muted">No history recorded for this account yet.</p>
          ) : (
            <ol className="sa-history">
              {detail.activity.map((a, i) => (
                <li key={`${a.at}-${i}`}>
                  <strong>{actionLabel(a.action)}</strong>{' '}
                  <span className="muted">{new Date(a.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                  {a.actorName && <span className="muted"> by {a.actorName}</span>}
                  {typeof a.meta.reason === 'string' && <span> Reason: {a.meta.reason}</span>}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Modal>
  );
}
