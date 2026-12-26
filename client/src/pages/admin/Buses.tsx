import { Fragment, useEffect, useCallback, useRef, useState, type FormEvent } from 'react';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { demoBusName } from '../../demo/fixtures';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAdminLive } from '../../components/admin/adminContext';
import { useEmptyPageRecovery, AsyncStatus, ConfirmDialog, Notice, PageHeader, failureText, useFocusTarget, whenText, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { StatusBadge } from '../../components/StatusBadge';
import { api } from '../../lib/api';
import { useOperationUpdates } from '../../lib/live';
import { useApiData } from '../../lib/useApiData';

interface BusRow {
  id: number;
  code: string;
  capacity: number;
  registrationNumber: string | null;
  status: string;
  driverName: string | null;
  routeCode: string | null;
}

/** Fleet management: add, rename, change capacity, and disable or enable buses. */
export function BusesPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const bus = searchParams.get('bus');
  // Reset page, filters and drafts when navigating between a linked bus and the full list.
  return <BusManagement key={bus === null ? 'all' : 'bus:' + bus} bus={bus} focusNew={searchParams.get('new') === '1' || location.hash === '#new-bus'} />;
}

function BusManagement({ bus, focusNew }: { bus: string | null; focusNew: boolean }) {
  const path = usePath();
  const isDemo = useIsDemo();
  const live = useAdminLive();
  const linked = bus !== null;
  const busId = bus && /^[1-9]\d*$/.test(bus) && Number.isSafeInteger(Number(bus)) ? Number(bus) : null;
  useFocusTarget('new-bus', !linked && focusNew);

  const [offset, setOffset] = useState(0);
  // Deleted buses are hidden from operational lists. This view lists them so an administrator can restore one.
  const [showArchived, setShowArchived] = useState(false);
  const [pendingArchive, setPendingArchive] = useState<BusRow | null>(null);
  const cancelArchive = useCallback(() => setPendingArchive(null), []);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');

  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(query.trim());
      setOffset(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [query]);
  const listPath = linked
    ? (busId === null ? null : `/api/admin/buses?id=${busId}&limit=1`)
    : `/api/admin/buses?limit=${PAGE_SIZE}&offset=${offset}&archived=${showArchived ? 1 : 0}&q=${encodeURIComponent(search)}${statusFilter === 'all' ? '' : `&status=${statusFilter}`}`;
  const list = useApiData<{ items: BusRow[]; total: number }>(listPath);
  useOperationUpdates('transport', list.invalidate);
  useEmptyPageRecovery(list.data?.items.length, list.loading, list.error, offset, setOffset);
  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);

  const [code, setCode] = useState('');
  const [registration, setRegistration] = useState('');
  const [capacity, setCapacity] = useState('40');

  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState({ code: '', capacity: '', registration: '' });
  const [editError, setEditError] = useState<string | null>(null);

  const [pendingDisable, setPendingDisable] = useState<BusRow | null>(null);
  // Stable so the dialog does not re-run its focus logic on every live tick.
  const cancelDisable = useCallback(() => setPendingDisable(null), []);

  const liveById = new Map(live.buses.map((b) => [b.busId, b] as const));
  const rows = list.data?.items ?? [];

  const [creating, setCreating] = useState(false);
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const rowBusyRef = useRef(false);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setMsg(null);
    try {
      await api('POST', '/api/admin/buses', { code: code.trim(), capacity: Number(capacity), registrationNumber: registration.trim() || undefined });
      setCode('');
      setRegistration('');
      setMsg({ tone: 'success', text: 'Bus added.' });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (b: BusRow) => {
    setEditingId(b.id);
    setDraft({ code: b.code, capacity: String(b.capacity), registration: b.registrationNumber ?? '' });
    setEditError(null);
  };

  const saveEdit = async (e: FormEvent, b: BusRow) => {
    e.preventDefault();
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(b.id);
    setEditError(null);
    const nextCode = draft.code.trim();
    try {
      await api('PATCH', `/api/admin/buses/${b.id}`, { code: nextCode, capacity: Number(draft.capacity), registrationNumber: draft.registration.trim() || null });
      setEditingId(null);
      setMsg({ tone: 'success', text: `Bus ${nextCode} saved.` });
      list.reload();
    } catch (err) {
      setEditError(failureText(err));
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const setBusStatus = async (b: BusRow, next: 'active' | 'disabled') => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(b.id);
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/buses/${b.id}`, { status: next });
      setMsg({ tone: 'success', text: next === 'active' ? `Bus ${b.code} enabled.` : `Bus ${b.code} disabled.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const archiveBus = async (b: BusRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(b.id);
    setMsg(null);
    try {
      await api('DELETE', `/api/admin/buses/${b.id}`);
      setMsg({ tone: 'success', text: `Bus ${b.code} deleted. Its history is kept and it can be restored from Deleted buses.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const restoreBus = async (b: BusRow) => {
    if (rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy(b.id);
    setMsg(null);
    try {
      await api('POST', `/api/admin/buses/${b.id}/restore`);
      setMsg({ tone: 'success', text: `Bus ${b.code} restored.` });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  };

  const gpsCell = (b: BusRow) => {
    if (!live.loaded) return 'Checking…';
    const lb = liveById.get(b.id);
    return lb ? <StatusBadge status={live.statusOf(lb)} /> : 'Location unknown';
  };

  const lastFixCell = (b: BusRow) => {
    const lb = liveById.get(b.id);
    if (!lb) return '—';
    return lb.position ? whenText(lb.position.recordedAt) : 'No fix yet';
  };

  return (
    <div className="admin-page admin-management">
      <PageHeader title={linked ? 'Bus details' : 'Fleet (Buses)'} lead={linked ? undefined : 'Manage your campus fleet and bus assignments.'} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {linked ? <Link className="admin-btn" to={path('/admin/buses')}>Show all buses</Link> : <>
        <details className="admin-editor">
          <summary>Add a bus</summary>
          <form id="new-bus" className="admin-form admin-toolbar" aria-label="Add bus" onSubmit={create}>
            <div className="admin-field">
              <label htmlFor="bus-code">Bus code</label>
              <input disabled={creating} id="bus-code" required maxLength={30} value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
            <div className="admin-field">
              <label htmlFor="bus-capacity">Capacity (1 to 200 seats)</label>
              <input disabled={creating} id="bus-capacity" type="number" min={1} max={200} required value={capacity} onChange={(e) => setCapacity(e.target.value)} />
            </div>
            <div className="admin-field">
              <label htmlFor="bus-registration">Registration number</label>
              <input disabled={creating} id="bus-registration" maxLength={32} value={registration} onChange={(e) => setRegistration(e.target.value)} />
            </div>
            <button className="admin-btn admin-btn-primary" type="submit" disabled={creating}>Add bus</button>
          </form>
        </details>

        <div className="admin-toolbar">
          <div className="admin-field">
            <label htmlFor="bus-search">Search buses</label>
            <input id="bus-search" type="search" value={query} maxLength={100} placeholder="Code, registration, driver or route" onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="bus-status-filter">Status</label>
            <select id="bus-status-filter" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value as 'all' | 'active' | 'disabled'); setOffset(0); }}>
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
          {(query || statusFilter !== 'all') && <button className="admin-btn" type="button" onClick={() => { setQuery(''); setStatusFilter('all'); setOffset(0); }}>Clear filters</button>}
        </div>
      </>}
      {linked && busId === null && <Notice tone="error">This bus link is invalid.</Notice>}
      {!live.connected && <p className="admin-muted">The live link is paused, so GPS status may be out of date.</p>}

      {listPath && (
        <AsyncStatus
          loading={list.loading || (list.data === null && list.error === null)}
          error={list.error}
          empty={list.data !== null && rows.length === 0}
        >
          {linked
            ? 'This bus is not available in your college. It may have been deleted.'
            : search || statusFilter !== 'all' ? 'No buses match these filters.' : showArchived ? 'No deleted buses.' : 'No buses yet. Add the first bus above.'}
        </AsyncStatus>
      )}

      {list.data && rows.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Buses, scroll sideways for more columns">
          <table className="admin-table directory">
            <caption>Buses</caption>
            <thead>
              <tr>
                <th scope="col">Bus</th>
                <th scope="col">Capacity</th>
                <th scope="col">Driver</th>
                <th scope="col">Route</th>
                <th scope="col">Status</th>
                <th scope="col">GPS status</th>
                <th scope="col">Last fix</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <Fragment key={b.id}>
                  <tr>
                    <th scope="row">
                      {isDemo && demoBusName(b.id, b.code) ? (
                        <>{demoBusName(b.id, b.code)}<p className="admin-muted">Bus {b.code}</p></>
                      ) : b.code}
                      {b.registrationNumber && <p className="admin-muted">{b.registrationNumber}</p>}
                    </th>
                    <td data-label="Capacity">{b.capacity}</td>
                    <td data-label="Driver">{b.driverName ?? (b.status === 'active' && !showArchived
                      ? <Link to={path(`/admin/trips?bus=${b.id}#assign`)}>Assign driver</Link> : '—')}</td>
                    <td data-label="Route">{b.routeCode ?? '—'}</td>
                    <td data-label="Status"><span className="admin-badge" data-state={b.status}>{b.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                    <td data-label="GPS status">{gpsCell(b)}</td>
                    <td data-label="Last fix">{lastFixCell(b)}</td>
                    <td data-label="Actions" className="admin-row-actions">
                      {showArchived ? (
                        <button className="admin-btn" type="button" disabled={rowBusy !== null} aria-label={`Restore bus ${b.code}`} onClick={() => void restoreBus(b)}>
                          Restore
                        </button>
                      ) : (
                        <>
                          <button className="admin-btn" type="button" disabled={rowBusy !== null} aria-label={`Edit bus ${b.code}`} aria-expanded={editingId === b.id} onClick={() => startEdit(b)}>
                            Edit
                          </button>
                          {b.status === 'active' ? (
                            <button className="admin-btn admin-btn-danger" type="button" disabled={rowBusy !== null} aria-label={`Disable bus ${b.code}`} onClick={() => setPendingDisable(b)}>
                              Disable
                            </button>
                          ) : (
                            <button className="admin-btn" type="button" disabled={rowBusy !== null} aria-label={`Enable bus ${b.code}`} onClick={() => void setBusStatus(b, 'active')}>
                              Enable
                            </button>
                          )}
                          <button className="admin-btn admin-btn-danger" type="button" disabled={rowBusy !== null} aria-label={`Delete bus ${b.code}`} onClick={() => setPendingArchive(b)}>
                            Delete
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                  {editingId === b.id && (
                    <tr>
                      <td colSpan={8}>
                        <form className="admin-form admin-toolbar" aria-label={`Edit bus ${b.code}`} onSubmit={(e) => saveEdit(e, b)}>
                          <div className="admin-field">
                            <label htmlFor={`edit-code-${b.id}`}>Bus code</label>
                            <input id={`edit-code-${b.id}`} disabled={rowBusy !== null} required maxLength={30} value={draft.code} onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))} />
                          </div>
                          <div className="admin-field">
                            <label htmlFor={`edit-capacity-${b.id}`}>Capacity (1 to 200 seats)</label>
                            <input
                              id={`edit-capacity-${b.id}`}
                              disabled={rowBusy !== null}
                              type="number"
                              min={1}
                              max={200}
                              required
                              value={draft.capacity}
                              onChange={(e) => setDraft((d) => ({ ...d, capacity: e.target.value }))}
                            />
                          </div>
                          <div className="admin-field">
                            <label htmlFor={`edit-registration-${b.id}`}>Registration number</label>
                            <input id={`edit-registration-${b.id}`} disabled={rowBusy !== null} maxLength={32} value={draft.registration} onChange={(e) => setDraft((d) => ({ ...d, registration: e.target.value }))} />
                          </div>
                          <div className="admin-row-actions">
                            <button className="admin-btn admin-btn-primary" type="submit" disabled={rowBusy !== null}>{rowBusy === b.id ? 'Saving…' : 'Save changes'}</button>
                            <button className="admin-btn" type="button" disabled={rowBusy !== null} onClick={() => setEditingId(null)}>Cancel edit</button>
                          </div>
                          {editError && <Notice tone="error">{editError}</Notice>}
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!linked && list.data && <Pager label="buses" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}

      <p className="admin-muted">Delete hides a bus from every operational list. Its trips, GPS history and audit records stay. Disabling a bus is still the way to pause it.</p>
      {!linked && (
        <button className="admin-btn" type="button" aria-pressed={showArchived} onClick={() => { list.setData(null); setShowArchived((v) => !v); setOffset(0); }}>
          {showArchived ? 'Show active buses' : 'Show deleted buses'}
        </button>
      )}

      {pendingArchive && (
        <ConfirmDialog
          title={`Delete bus ${pendingArchive.code}?`}
          message="The bus disappears from dashboards and assignment lists. Its trips, GPS history and audit records are kept, and it can be restored from Deleted buses. Deletion is refused while a trip is running or the bus is assigned to a driver."
          confirmLabel="Delete bus"
          danger
          onCancel={cancelArchive}
          onConfirm={() => {
            const target = pendingArchive;
            setPendingArchive(null);
            void archiveBus(target);
          }}
        />
      )}
      {pendingDisable && (
        <ConfirmDialog
          title={`Disable bus ${pendingDisable.code}?`}
          message="Its current assignment ends and the bus is no longer offered for new assignments. Disabling is refused while a trip is running on it."
          confirmLabel="Disable bus"
          danger
          onCancel={cancelDisable}
          onConfirm={() => {
            const target = pendingDisable;
            setPendingDisable(null);
            void setBusStatus(target, 'disabled');
          }}
        />
      )}
    </div>
  );
}
