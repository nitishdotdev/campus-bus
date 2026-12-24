import { useOperationUpdates } from '../../lib/live';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAdminLive } from '../../components/admin/adminContext';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, failureText, useFocusTarget, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { TemporaryPasswordPanel } from '../../components/TemporaryPassword';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

interface DriverRow {
  id: number;
  email: string;
  fullName: string;
  role: string;
  status: string;
  createdAt: string;
  assignedBusId: number | null;
  assignedBusCode: string | null;
  assignedRouteCode: string | null;
}

/** Driver accounts: create, enable or disable, issue a temporary password, and see the current assignment and trip. */
export function DriversPage() {
  const path = usePath();
  const demo = useIsDemo();
  const live = useAdminLive();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('new-driver', searchParams.get('new') === '1' || location.hash === '#new-driver');

  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(query.trim());
      setOffset(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [query]);
  const drivers = useApiData<{ items: DriverRow[]; total: number }>(`/api/admin/users?role=driver&q=${encodeURIComponent(search)}&limit=${PAGE_SIZE}&offset=${offset}`);

  useOperationUpdates('transport', drivers.invalidate);
  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [pendingDisable, setPendingDisable] = useState<DriverRow | null>(null);
  const [pendingPassword, setPendingPassword] = useState<DriverRow | null>(null);
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);
  // Stable callbacks so dialogs do not re-run their focus logic on every live tick.
  const cancelDisable = useCallback(() => setPendingDisable(null), []);
  const cancelPassword = useCallback(() => setPendingPassword(null), []);

  const liveById = new Map(live.buses.map((b) => [b.busId, b] as const));

  const [creating, setCreating] = useState(false);
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const rowBusyRef = useRef(false);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setMsg(null);
    try {
      await api('POST', '/api/admin/drivers', demo ? { fullName: fullName.trim() } : { fullName: fullName.trim(), email: email.trim(), password });
      setFullName('');
      setEmail('');
      setPassword('');
      setMsg({ tone: 'success', text: demo ? 'Fictional driver added to this demo.' : 'Driver account created. The driver must change the initial password at first sign-in.' });
      drivers.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setCreating(false);
    }
  };

  const setStatus = async (d: DriverRow, next: 'active' | 'disabled') => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(d.id);
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/users/${d.id}`, { status: next });
      setMsg({ tone: 'success', text: next === 'active' ? `${d.fullName} is enabled.` : `${d.fullName} is disabled.` });
      drivers.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const issuePassword = async (d: DriverRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(d.id);
    setMsg(null);
    try {
      const r = await api<{ temporaryPassword: string }>('POST', `/api/admin/users/${d.id}/temporary-password`, {});
      setIssued({ name: d.fullName, password: r.temporaryPassword });
      drivers.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const assignmentCell = (d: DriverRow) => d.assignedBusId === null
    ? 'Not assigned'
    : `${d.assignedBusCode} · ${d.assignedRouteCode}`;

  const tripCell = (d: DriverRow) => {
    if (d.assignedBusId === null) return 'Not on trip';
    if (!live.loaded) return 'Checking…';
    const lb = liveById.get(d.assignedBusId);
    if (!lb) return 'Unknown';
    return lb.tripActive ? 'On trip' : 'Not on trip';
  };

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Drivers"
        lead="Crew accounts, assignments and current trips."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <section className="admin-card" aria-labelledby="create-driver-heading">
        <h2 id="create-driver-heading">Create a driver account</h2>
        <form id="new-driver" className="admin-form admin-toolbar" aria-label="Create driver" onSubmit={create}>
          <div className="admin-field">
            <label htmlFor="driver-name">Full name</label>
            <input disabled={creating} id="driver-name" required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          {!demo && <>
          <div className="admin-field">
            <label htmlFor="driver-email">Email</label>
            <input disabled={creating} id="driver-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="driver-password">Initial password (10 characters or more)</label>
            <input disabled={creating}
              id="driver-password"
              type="password"
              minLength={10}
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          </>}
          <button className="admin-btn admin-btn-primary" type="submit" disabled={creating}>Create driver</button>
        </form>
        <p className="admin-muted">{demo ? 'Use a fictional name. No email, password, or real account is created.' : 'The driver must change this password at first sign-in.'}</p>
      </section>

      {issued && <TemporaryPasswordPanel name={issued.name} password={issued.password} onClose={() => setIssued(null)} />}

      <label className="admin-field">Search drivers
        <input type="search" maxLength={100} value={query} placeholder="Name or email" onChange={e => setQuery(e.target.value)} />
      </label>
      <AsyncStatus
        loading={drivers.loading || (drivers.data === null && drivers.error === null)}
        error={drivers.error}
        empty={drivers.data !== null && drivers.data.items.length === 0}
      >
        {search ? 'No matching drivers.' : 'No driver accounts yet. Create the first one above.'}
      </AsyncStatus>

      {drivers.data && drivers.data.items.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Drivers, scroll sideways for more columns">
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
                  <th scope="row">{d.fullName} <small className="admin-muted">#{d.id}</small></th>
                  <td>{d.email}</td>
                  <td><span className="admin-badge">{d.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                  <td>{assignmentCell(d)}</td>
                  <td>{tripCell(d)}</td>
                  <td className="admin-row-actions">
                    {d.status === 'active' ? (
                      <button className="admin-btn admin-btn-danger" type="button" disabled={rowBusy !== null} aria-label={`Disable ${d.fullName}`} onClick={() => setPendingDisable(d)}>
                        Disable
                      </button>
                    ) : (
                      <button className="admin-btn" type="button" disabled={rowBusy !== null} aria-label={`Enable ${d.fullName}`} onClick={() => void setStatus(d, 'active')}>
                        Enable
                      </button>
                    )}
                        {!demo && <button className="admin-btn" type="button" disabled={rowBusy !== null} aria-label={`Issue temporary password for ${d.fullName}`} onClick={() => setPendingPassword(d)}>
                      Temporary password
                    </button>}
                    {d.status === 'active' && <Link className="admin-btn" to={path(`/admin/trips?driver=${d.id}#assign`)}>
                      Assign bus<span className="sr-only"> to {d.fullName}</span>
                    </Link>}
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
