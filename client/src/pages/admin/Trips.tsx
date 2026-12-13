import { useIsDemo } from '../../lib/rolePath';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAdminLive } from '../../components/admin/adminContext';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, failureText, etaText, useFocusTarget, whenText, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { StatusBadge } from '../../components/StatusBadge';
import { useOperationUpdates } from '../../lib/live';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

interface TripRow {
  id: number;
  status: string;
  source: string;
  startedAt: string;
  endedAt: string | null;
  nextStopIndex: number;
  lastSeq: number | null;
  busCode: string;
  routeCode: string;
  driverName: string;
}

interface AssignmentRow {
  id: number;
  acknowledgedAt: string | null;
  active: boolean;
  driverId: number;
  busId: number;
  routeId: number;
  driverName: string;
  busCode: string;
  routeCode: string;
}

const jumpTarget = { scrollMarginBlockStart: 'calc(var(--demo-admin-top, var(--a-header-h)) + 12px)' };

/** Trips running now and recent history, assignment of drivers to buses and routes, and assignment endings. */
export function TripsPage() {
  const demo = useIsDemo();
  const live = useAdminLive();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('assign', searchParams.get('new') === '1' || location.hash === '#assign');

  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);

  const ongoing = useApiData<{ items: TripRow[]; total: number }>('/api/admin/trips?status=active&limit=100&offset=0');
  const [recentOffset, setRecentOffset] = useState(0);
  const recent = useApiData<{ items: TripRow[]; total: number }>(`/api/admin/trips?status=ended&limit=${PAGE_SIZE}&offset=${recentOffset}`);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedSnapshot, setSelectedSnapshot] = useState<TripRow | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const selectTrip = (t: TripRow, trigger: HTMLButtonElement) => {
    detailTrigger.current = trigger;
    setSelectedId(t.id);
    setSelectedSnapshot(t);
    requestAnimationFrame(() => document.getElementById('trip-detail-heading')?.focus());
  };
  const detail = [...(ongoing.data?.items ?? []), ...(recent.data?.items ?? [])].find((t) => t.id === selectedId) ?? selectedSnapshot;

  const drivers = useApiData<{ items: { id: number; fullName: string; status: string }[] }>('/api/admin/users?role=driver&limit=100&offset=0');
  const buses = useApiData<{ items: { id: number; code: string; status: string }[] }>('/api/admin/buses?limit=100&offset=0');
  const routes = useApiData<{ routes: { id: number; code: string; status: string }[] }>('/api/admin/routes?limit=100&offset=0');

  const [driverId, setDriverId] = useState('');
  const [busId, setBusId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [replacement, setReplacement] = useState<AssignmentRow | null>(null);
  const [saving, setSaving] = useState<'assign' | 'end' | null>(null);

  const resetAssignment = () => {
    setReplacement(null);
    setDriverId('');
    setBusId('');
    setRouteId('');
  };
  const editAssignment = (assignment: AssignmentRow) => {
    setReplacement(assignment);
    setDriverId(String(assignment.driverId));
    setBusId(String(assignment.busId));
    setRouteId(String(assignment.routeId));
    setMsg(null);
    document.getElementById('assign-bus')?.focus();
  };

  const [assignOffset, setAssignOffset] = useState(0);
  const assignments = useApiData<{ items: AssignmentRow[]; total: number }>(`/api/admin/assignments?limit=${PAGE_SIZE}&offset=${assignOffset}`);
  const invalidateAssignments = assignments.invalidate;
  const invalidateOngoing = ongoing.invalidate;
  const invalidateRecent = recent.invalidate;
  const refreshTransport = useCallback(() => {
    invalidateAssignments(); invalidateOngoing(); invalidateRecent();
  }, [invalidateAssignments, invalidateOngoing, invalidateRecent]);
  useOperationUpdates('transport', refreshTransport);
  const [pendingEnd, setPendingEnd] = useState<AssignmentRow | null>(null);
  const cancelEnd = useCallback(() => setPendingEnd(null), []);

  const liveByCode = new Map(live.buses.map((b) => [b.busCode, b] as const));

  const assign = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setMsg(null);
    if (!driverId || !busId || !routeId) {
      setMsg({ tone: 'error', text: 'Choose a driver, a bus and a route.' });
      return;
    }
    setSaving('assign');
    try {
      await api('POST', '/api/admin/assignments', {
        driverId: Number(driverId), busId: Number(busId), routeId: Number(routeId),
        replacesAssignmentId: replacement?.id
      });
      resetAssignment();
      setMsg({ tone: 'success', text: replacement ? (demo ? 'Demo assignment replaced.' : 'Assignment replaced. The driver has been notified.') : 'Assignment created.' });
      assignments.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const endAssignment = async (a: AssignmentRow) => {
    if (saving) return;
    setSaving('end');
    setMsg(null);
    try {
      await api('PATCH', `/api/admin/assignments/${a.id}`, { active: false });
      if (replacement?.id === a.id) resetAssignment();
      setMsg({ tone: 'success', text: `Assignment of ${a.driverName} ended.` });
      assignments.reload();
      ongoing.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const liveCells = (t: TripRow) => {
    const lb = liveByCode.get(t.busCode);
    return {
      nextStop: lb?.nextStopName ?? '—',
      eta: lb ? etaText(lb.etaToNextStopS, lb.etaUncertaintyS) : 'Unavailable',
      status: !live.loaded ? 'Checking…' : lb ? <StatusBadge status={live.statusOf(lb)} /> : 'Location unknown'
    };
  };

  return (
    <div className="admin-page">
      <PageHeader
        title="Trips and assignments"
        lead="Drivers start and end trips on their own device."
        actions={
          <nav className="admin-row-actions" aria-label="Trip sections">
            <a className="admin-btn" href="#ongoing-heading">Running</a>
            <a className="admin-btn" href="#assignments-heading">Assignments</a>
            <a className="admin-btn" href="#recent-heading">History</a>
          </nav>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <section className="admin-card" aria-labelledby="assign-heading">
        <h2 id="assign-heading">{replacement ? 'Replace assignment' : 'Assign a driver'}</h2>
        {replacement && (
          <p className="admin-muted">
            Replace {replacement.driverName}’s assignment for {replacement.busCode} on {replacement.routeCode}. End any running trip first.
          </p>
        )}
        {(drivers.error || buses.error || routes.error) && (
          <Notice tone="error">{drivers.error ?? buses.error ?? routes.error}</Notice>
        )}
        <form id="assign" className="admin-form admin-toolbar" aria-label={replacement ? 'Replace assignment' : 'Create assignment'} onSubmit={assign}>
          <div className="admin-field">
            <label htmlFor="assign-driver">Driver</label>
            <select id="assign-driver" disabled={saving !== null || !drivers.data} required value={driverId} onChange={(e) => setDriverId(e.target.value)}>
              <option value="">{drivers.data ? 'Choose…' : 'Loading…'}</option>
              {drivers.data?.items.filter((d) => d.status === 'active').map((d) => (
                <option key={d.id} value={d.id}>{d.fullName}</option>
              ))}
            </select>
          </div>
          <div className="admin-field">
            <label htmlFor="assign-bus">Bus</label>
            <select id="assign-bus" disabled={saving !== null || !buses.data} required value={busId} onChange={(e) => setBusId(e.target.value)}>
              <option value="">{buses.data ? 'Choose…' : 'Loading…'}</option>
              {buses.data?.items.filter((b) => b.status === 'active').map((b) => (
                <option key={b.id} value={b.id}>{b.code}</option>
              ))}
            </select>
          </div>
          <div className="admin-field">
            <label htmlFor="assign-route">Route</label>
            <select id="assign-route" disabled={saving !== null || !routes.data} required value={routeId} onChange={(e) => setRouteId(e.target.value)}>
              <option value="">{routes.data ? 'Choose…' : 'Loading…'}</option>
              {routes.data?.routes.filter((r) => r.status === 'active').map((r) => (
                <option key={r.id} value={r.id}>{r.code}</option>
              ))}
            </select>
          </div>
          <button className="admin-btn admin-btn-primary" type="submit" disabled={saving !== null || !drivers.data || !buses.data || !routes.data}>
            {saving === 'assign' ? 'Saving…' : replacement ? 'Replace assignment' : 'Assign'}
          </button>
          {replacement && <button className="admin-btn" type="button" disabled={saving !== null} onClick={resetAssignment}>Cancel replacement</button>}
        </form>
      </section>

      <section aria-labelledby="ongoing-heading">
        <h2 id="ongoing-heading" tabIndex={-1} style={jumpTarget}>Ongoing trips</h2>
        <AsyncStatus
          loading={ongoing.loading || (ongoing.data === null && ongoing.error === null)}
          error={ongoing.error}
          empty={ongoing.data !== null && ongoing.data.items.length === 0}
        >
          No trips are running right now.
        </AsyncStatus>
        {ongoing.data && ongoing.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table">
              <caption>Ongoing trips</caption>
              <thead>
                <tr>
                  <th scope="col">Bus</th>
                  <th scope="col">Route</th>
                  <th scope="col">Driver</th>
                  <th scope="col">Started</th>
                  <th scope="col">Next stop</th>
                  <th scope="col">ETA</th>
                  <th scope="col">Status</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {ongoing.data.items.map((t) => {
                  const cells = liveCells(t);
                  return (
                    <tr key={t.id}>
                      <th scope="row">
                        {t.busCode}{' '}
                        {t.source === 'simulated' && <span className="admin-badge">Simulated</span>}
                      </th>
                      <td>{t.routeCode}</td>
                      <td>{t.driverName}</td>
                      <td>{whenText(t.startedAt)}</td>
                      <td>{cells.nextStop}</td>
                      <td>{cells.eta}</td>
                      <td>{cells.status}</td>
                      <td>
                        <button className="admin-btn" type="button" onClick={(event) => selectTrip(t, event.currentTarget)} aria-pressed={selectedId === t.id}>
                          Details<span className="sr-only"> for trip on bus {t.busCode}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detail && (
        <section className="admin-card" aria-labelledby="trip-detail-heading">
          <h2 id="trip-detail-heading" tabIndex={-1} style={jumpTarget}>Trip details</h2>
          <dl className="admin-facts">
            <div><dt>Bus</dt><dd>{detail.busCode}</dd></div>
            <div><dt>Route</dt><dd>{detail.routeCode}</dd></div>
            <div><dt>Driver</dt><dd>{detail.driverName}</dd></div>
            <div><dt>Started</dt><dd>{whenText(detail.startedAt)}</dd></div>
            <div><dt>Ended</dt><dd>{detail.endedAt ? whenText(detail.endedAt) : 'Still running'}</dd></div>
            <div><dt>Last sequence number</dt><dd>{detail.lastSeq ?? 'No samples yet'}</dd></div>
            <div>
              <dt>Source</dt>
              <dd>{detail.source === 'simulated' ? 'Simulated (test data, not device GPS)' : 'Production (device GPS)'}</dd>
            </div>
          </dl>
          <button className="admin-btn" type="button" onClick={() => {
            setSelectedId(null);
            setSelectedSnapshot(null);
            if (detailTrigger.current?.isConnected) detailTrigger.current.focus();
            else document.getElementById('ongoing-heading')?.focus();
          }}>
            Close details
          </button>
        </section>
      )}

      <section aria-labelledby="recent-heading">
        <h2 id="recent-heading" tabIndex={-1} style={jumpTarget}>Recent trips</h2>
        <AsyncStatus
          loading={recent.loading || (recent.data === null && recent.error === null)}
          error={recent.error}
          empty={recent.data !== null && recent.data.items.length === 0}
        >
          No trips have ended yet.
        </AsyncStatus>
        {recent.data && recent.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table">
              <caption>Recent trips</caption>
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Ended</th>
                  <th scope="col">Bus</th>
                  <th scope="col">Route</th>
                  <th scope="col">Driver</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {recent.data.items.map((t) => (
                  <tr key={t.id}>
                    <th scope="row">{whenText(t.startedAt)}</th>
                    <td>{whenText(t.endedAt)}</td>
                    <td>{t.busCode}{t.source === 'simulated' && <> <span className="admin-badge">Simulated</span></>}</td>
                    <td>{t.routeCode}</td>
                    <td>{t.driverName}</td>
                    <td>
                      <button className="admin-btn" type="button" onClick={(event) => selectTrip(t, event.currentTarget)} aria-pressed={selectedId === t.id}>
                        Details<span className="sr-only"> for trip on bus {t.busCode}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {recent.data && <Pager label="recent trips" total={recent.data.total} limit={PAGE_SIZE} offset={recentOffset} onChange={setRecentOffset} />}
      </section>

      <section aria-labelledby="assignments-heading">
        <h2 id="assignments-heading" tabIndex={-1} style={jumpTarget}>Assignments</h2>
        <AsyncStatus
          loading={assignments.loading || (assignments.data === null && assignments.error === null)}
          error={assignments.error}
          empty={assignments.data !== null && assignments.data.items.length === 0}
        >
          No assignments yet. Assign a driver above.
        </AsyncStatus>
        {assignments.data && assignments.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table">
              <caption>Assignments</caption>
              <thead>
                <tr>
                  <th scope="col">Driver</th>
                  <th scope="col">Bus</th>
                  <th scope="col">Route</th>
                  <th scope="col">State</th>
                  <th scope="col">Driver confirmation</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {assignments.data.items.map((a) => (
                  <tr key={a.id}>
                    <th scope="row">{a.driverName}</th>
                    <td>{a.busCode}</td>
                    <td>{a.routeCode}</td>
                    <td><span className="admin-badge">{a.active ? 'Active' : 'Ended'}</span></td>
                    <td>{a.acknowledgedAt ? <>Accepted by driver <time dateTime={a.acknowledgedAt}>{whenText(a.acknowledgedAt)}</time></> : a.active ? 'Awaiting driver confirmation' : 'Not confirmed'}</td>
                    <td className="admin-row-actions">
                      {a.active && <>
                        <button className="admin-btn" type="button" disabled={saving !== null} aria-label={`Replace assignment of ${a.driverName}`} onClick={() => editAssignment(a)}>
                          Replace
                        </button>
                        <button className="admin-btn admin-btn-danger" type="button" disabled={saving !== null} aria-label={`End assignment of ${a.driverName}`} onClick={() => setPendingEnd(a)}>
                          End
                        </button>
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {assignments.data && <Pager label="assignments" total={assignments.data.total} limit={PAGE_SIZE} offset={assignOffset} onChange={setAssignOffset} />}
      </section>

      <Unsupported title="Schedule a future trip">
        Schedules are departure times only. A trip starts when a driver starts it on their device, so nothing can be booked in advance from this page.
      </Unsupported>
      {pendingEnd && (
        <ConfirmDialog
          title={`End the assignment of ${pendingEnd.driverName}?`}
          message={`${pendingEnd.driverName} will no longer be assigned to bus ${pendingEnd.busCode} on route ${pendingEnd.routeCode}. If a trip is running, ending the assignment also ends the trip and stops live tracking.`}
          confirmLabel="End assignment"
          danger
          onCancel={cancelEnd}
          onConfirm={() => {
            const target = pendingEnd;
            setPendingEnd(null);
            void endAssignment(target);
          }}
        />
      )}
    </div>
  );
}
