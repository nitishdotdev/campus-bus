import { useCallback, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAdminLive } from '../../components/admin/adminContext';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, errText, useFocusTarget } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { TemporaryPasswordPanel } from '../../components/TemporaryPassword';
import { ApiError, api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

interface DriverRow {
  id: number;
  email: string;
  fullName: string;
  role: string;
  status: string;
  createdAt: string;
}

interface AssignmentRow {
  id: number;
  active: boolean;
  driverId: number;
  busId: number;
  busCode: string;
  routeCode: string;
}

interface Msg {
  tone: 'success' | 'error';
  text: string;
}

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

/** Driver accounts: create, enable or disable, issue a temporary password, and see the current assignment and trip. */
export function DriversPage() {
  const live = useAdminLive();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('new-driver', searchParams.get('new') === '1' || location.hash === '#new-driver');

  const [offset, setOffset] = useState(0);
  const drivers = useApiData<{ items: DriverRow[]; total: number }>(`/api/admin/users?role=driver&limit=${PAGE_SIZE}&offset=${offset}`);
  // Active assignments sort first on the server, so the first 100 rows include every active one unless there are more than 100.
  const assignments = useApiData<{ items: AssignmentRow[]; total: number }>('/api/admin/assignments?limit=100&offset=0');

  const [msg, setMsg] = useState<Msg | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [pendingDisable, setPendingDisable] = useState<DriverRow | null>(null);
  const [pendingPassword, setPendingPassword] = useState<DriverRow | null>(null);
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);
  // Stable callbacks so dialogs do not re-run their focus logic on every live tick.
  const cancelDisable = useCallback(() => setPendingDisable(null), []);
  const cancelPassword = useCallback(() => setPendingPassword(null), []);

  const activeByDriver = new Map((assignments.data?.items ?? []).filter((a) => a.active).map((a) => [a.driverId, a] as const));
  const liveById = new Map(live.buses.map((b) => [b.busId, b] as const));

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api('POST', '/api/admin/drivers', { fullName: fullName.trim(), email: email.trim(), password });
      setFullName('');
      setEmail('');
      setPassword('');
      setMsg({ tone: 'success', text: 'Driver account created. The driver must change the initial password at first sign-in.' });
      drivers.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const setStatus = async (d: DriverRow, next: 'active' | 'disabled') => {
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/users/${d.id}`, { status: next });
      setMsg({ tone: 'success', text: next === 'active' ? `${d.fullName} is enabled.` : `${d.fullName} is disabled.` });
      drivers.reload();
      assignments.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const issuePassword = async (d: DriverRow) => {
    setMsg(null);
    try {
      const r = await api<{ temporaryPassword: string }>('POST', `/api/admin/users/${d.id}/temporary-password`, {});
      setIssued({ name: d.fullName, password: r.temporaryPassword });
      drivers.reload();
      assignments.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const assignmentCell = (d: DriverRow) => {
    if (assignments.error) return 'Unavailable';
    if (!assignments.data) return 'Loading…';
    const a = activeByDriver.get(d.id);
    return a ? `${a.busCode} · ${a.routeCode}` : 'Not assigned';
  };

  const tripCell = (d: DriverRow) => {
    const a = activeByDriver.get(d.id);
    if (!a) return 'Not on trip';
    if (!live.loaded) return 'Checking…';
    const lb = liveById.get(a.busId);
    if (!lb) return 'Unknown';
    return lb.tripActive ? 'On trip' : 'Not on trip';
  };

  return (
    <div className="admin-page">
      <PageHeader
        title="Drivers"
        lead="Driver accounts are created here. Drivers cannot register themselves. Assign a driver to a bus and route on the Trips page."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <section className="admin-card" aria-labelledby="create-driver-heading">
        <h2 id="create-driver-heading">Create a driver account</h2>
        <form id="new-driver" className="admin-form admin-toolbar" aria-label="Create driver" onSubmit={create}>
          <div className="admin-field">
            <label htmlFor="driver-name">Full name</label>
            <input id="driver-name" required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="driver-email">Email</label>
            <input id="driver-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="driver-password">Initial password (10 characters or more)</label>
            <input
              id="driver-password"
              type="password"
              minLength={10}
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <button className="admin-btn admin-btn-primary" type="submit">Create driver</button>
        </form>
        <p className="admin-muted">The driver must change this password at first sign-in.</p>
      </section>

      {issued && <TemporaryPasswordPanel name={issued.name} password={issued.password} onClose={() => setIssued(null)} />}

      <AsyncStatus
        loading={drivers.loading || (drivers.data === null && drivers.error === null)}
        error={drivers.error}
        empty={drivers.data !== null && drivers.data.items.length === 0}
      >
        No driver accounts yet. Create the first one above.
      </AsyncStatus>

      {drivers.data && drivers.data.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
          <table className="admin-table">
            <caption>Drivers</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Account</th>
                <th scope="col">Assigned bus and route</th>
                <th scope="col">Trip</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {drivers.data.items.map((d) => (
                <tr key={d.id}>
                  <th scope="row">{d.fullName}</th>
                  <td>{d.email}</td>
                  <td><span className="admin-badge">{d.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                  <td>{assignmentCell(d)}</td>
                  <td>{tripCell(d)}</td>
                  <td className="admin-row-actions">
                    {d.status === 'active' ? (
                      <button className="admin-btn admin-btn-danger" type="button" aria-label={`Disable ${d.fullName}`} onClick={() => setPendingDisable(d)}>
                        Disable
                      </button>
                    ) : (
                      <button className="admin-btn" type="button" aria-label={`Enable ${d.fullName}`} onClick={() => void setStatus(d, 'active')}>
                        Enable
                      </button>
                    )}
                    <button className="admin-btn" type="button" aria-label={`Issue temporary password for ${d.fullName}`} onClick={() => setPendingPassword(d)}>
                      Temporary password
                    </button>
                    <Link className="admin-btn" to="/admin/trips#assign">
                      Assign bus<span className="sr-only"> to {d.fullName}</span>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {drivers.data && <Pager label="drivers" total={drivers.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}

      <Unsupported title="Change a driver's name or email">
        There is no endpoint for editing account details yet. Create a new account for the correct details and disable the old one.
      </Unsupported>
      <Unsupported title="Delete a driver">
        Accounts cannot be deleted, because trip history refers to them. Disable the account instead. A disabled driver cannot sign in until enabled.
      </Unsupported>

      {pendingDisable && (
        <ConfirmDialog
          title={`Disable ${pendingDisable.fullName}?`}
          message="Their sessions end, any active trip ends, and their bus assignment is deactivated. They cannot sign in until the account is enabled again."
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
