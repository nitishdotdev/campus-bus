import { useCallback, useEffect, useState } from 'react';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, errText, whenText } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { TemporaryPasswordPanel } from '../../components/TemporaryPassword';
import { ApiError, api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

type Role = 'student' | 'driver' | 'admin';
type RoleFilter = '' | Role;
type StatusFilter = '' | 'active' | 'disabled';

interface UserRow {
  id: number;
  email: string;
  fullName: string;
  role: Role;
  status: string;
  createdAt: string;
}

interface Msg {
  tone: 'success' | 'error';
  text: string;
}

const ROLE_LABEL: Record<Role, string> = { student: 'Student', driver: 'Driver', admin: 'Administrator' };

/** Field-level validation reasons from the server replace the generic message, so the user sees what to fix. */
function failureText(err: unknown): string {
  if (!(err instanceof ApiError)) return errText(err);
  const reasons: string[] = [];
  if (Array.isArray(err.details)) {
    for (const d of err.details as { path?: unknown; message?: unknown }[]) {
      if (d && typeof d.message === 'string') reasons.push(typeof d.path === 'string' && d.path ? `${d.path}: ${d.message}` : d.message);
    }
  }
  return reasons.length > 0 ? reasons.join(' ') : err.message;
}

/**
 * All accounts with search and filters. Students and drivers can be enabled, disabled or given a
 * temporary password. Administrator rows are read-only here.
 */
export function UsersPage({ initialRole }: { initialRole?: Role }) {
  const [roleFilter, setRoleFilter] = useState<RoleFilter>(initialRole ?? '');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [offset, setOffset] = useState(0);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [msg, setMsg] = useState<Msg | null>(null);
  const [pendingDisable, setPendingDisable] = useState<UserRow | null>(null);
  const [pendingPassword, setPendingPassword] = useState<UserRow | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [invite, setInvite] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);

  // A new route preset (for example /admin/students to /admin/drivers) replaces the role filter.
  const [presetSeen, setPresetSeen] = useState(initialRole);
  if (presetSeen !== initialRole) {
    setPresetSeen(initialRole);
    setRoleFilter(initialRole ?? '');
    setOffset(0);
  }

  // Search waits for a short pause in typing before it asks the server.
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(id);
  }, [text]);

  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (roleFilter) params.set('role', roleFilter);
  if (statusFilter) params.set('status', statusFilter);
  if (query) params.set('q', query);
  const list = useApiData<{ items: UserRow[]; total: number }>(`/api/admin/users?${params.toString()}`);

  const cancelDisable = useCallback(() => setPendingDisable(null), []);
  const cancelPassword = useCallback(() => setPendingPassword(null), []);

  const setStatus = async (u: UserRow, next: 'active' | 'disabled') => {
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/users/${u.id}`, { status: next });
      setMsg({ tone: 'success', text: next === 'active' ? `${u.fullName} is enabled.` : `${u.fullName} is disabled.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const issuePassword = async (u: UserRow) => {
    setMsg(null);
    try {
      const r = await api<{ temporaryPassword: string }>('POST', `/api/admin/users/${u.id}/temporary-password`, {});
      setIssued({ name: u.fullName, password: r.temporaryPassword });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const filtered = roleFilter !== '' || statusFilter !== '' || query !== '';

  return (
    <div className="admin-page">
      <PageHeader
        title="Users"
        lead="Students, drivers and administrators. Students and drivers can be enabled, disabled or given a temporary password here. Administrator accounts are shown for reference only."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {issued && <TemporaryPasswordPanel name={issued.name} password={issued.password} onClose={() => setIssued(null)} />}

      <form className="admin-toolbar" onSubmit={async (event) => {
        event.preventDefault();
        setInvite(null);
        setMsg(null);
        setInviting(true);
        try {
          const result = await api<{ invitation: string }>('POST', '/api/admin/student-invitations', { email: inviteEmail });
          setInvite(result.invitation);
        } catch (error) {
          setMsg({ tone: 'error', text: failureText(error) });
        } finally {
          setInviting(false);
        }
      }}>
        <div className="admin-field">
          <label htmlFor="invite-email">Verified student email</label>
          <input id="invite-email" type="email" required maxLength={254} value={inviteEmail} onChange={(event) => { setInvite(null); setInviteEmail(event.target.value); }} />
        </div>
        <button className="nb-btn" type="submit" disabled={inviting}>{inviting ? 'Creating invitation…' : 'Invite student'}</button>
      </form>
      {invite && <div role="status">
        <p>Send this one-time code privately to {inviteEmail}. It expires in 48 hours.</p>
        <label>Invitation code <input readOnly value={invite} onFocus={(event) => event.currentTarget.select()} /></label>
        <button className="nb-btn" type="button" onClick={() => setInvite(null)}>Hide code</button>
      </div>}

      <div className="admin-toolbar">
        <div className="admin-field">
          <label htmlFor="user-search">Search users</label>
          <input
            id="user-search"
            type="search"
            maxLength={100}
            placeholder="Name or email"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        <div className="admin-field">
          <label htmlFor="user-role">Role</label>
          <select
            id="user-role"
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value as RoleFilter);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            <option value="student">Students</option>
            <option value="driver">Drivers</option>
            <option value="admin">Administrators</option>
          </select>
        </div>
        <div className="admin-field">
          <label htmlFor="user-status">Account state</label>
          <select
            id="user-status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as StatusFilter);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>
      </div>

      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.items.length === 0}
      >
        {filtered ? 'No users match these filters.' : 'No users yet.'}
      </AsyncStatus>

      {list.data && list.data.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Accounts, scroll sideways for more columns">
          <table className="admin-table">
            <caption>{initialRole === 'student' ? 'Students' : 'Users'}</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Account state</th>
                <th scope="col">Created</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((u) => (
                <tr key={u.id}>
                  <th scope="row">{u.fullName}</th>
                  <td>{u.email}</td>
                  <td>{ROLE_LABEL[u.role] ?? u.role}</td>
                  <td><span className="admin-badge">{u.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                  <td>{whenText(u.createdAt)}</td>
                  <td className="admin-row-actions">
                    {u.role === 'admin' ? (
                      <span className="admin-muted">Managed by the server owner</span>
                    ) : (
                      <>
                        {u.status === 'active' ? (
                          <button className="admin-btn admin-btn-danger" type="button" aria-label={`Disable ${u.fullName}`} onClick={() => setPendingDisable(u)}>
                            Disable
                          </button>
                        ) : (
                          <button className="admin-btn" type="button" aria-label={`Enable ${u.fullName}`} onClick={() => void setStatus(u, 'active')}>
                            Enable
                          </button>
                        )}
                        <button className="admin-btn" type="button" aria-label={`Issue temporary password for ${u.fullName}`} onClick={() => setPendingPassword(u)}>
                          Temporary password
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
      {list.data && <Pager label="users" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}

      <Unsupported title="Revoke all sessions">
        There is no separate endpoint. Disabling an account, or issuing a temporary password, ends that account's sessions.
      </Unsupported>
      <Unsupported title="Create administrator">
        Administrator accounts are never created from this page. Create one from the server shell with the bootstrap command in docs/DEPLOYMENT.md.
      </Unsupported>

      {pendingDisable && (
        <ConfirmDialog
          title={`Disable ${pendingDisable.fullName}?`}
          message="Their sessions end, and they cannot sign in until the account is enabled again. For a driver, any active trip ends and the bus assignment is deactivated."
          confirmLabel="Disable account"
          danger
          onCancel={cancelDisable}
          onConfirm={() => {
            const target = pendingDisable;
            setPendingDisable(null);
            void setStatus(target, 'disabled');
          }}
        />
      )}
      {pendingPassword && (
        <ConfirmDialog
          title="Issue a temporary password?"
          message={`This ends every active session for ${pendingPassword.fullName} and requires a new password at sign-in. The password is shown once, on this screen, and is not recorded in the activity log.`}
          confirmLabel={`Confirm issue temporary password for ${pendingPassword.fullName}`}
          danger
          onCancel={cancelPassword}
          onConfirm={() => {
            const target = pendingPassword;
            setPendingPassword(null);
            void issuePassword(target);
          }}
        />
      )}
    </div>
  );
}
