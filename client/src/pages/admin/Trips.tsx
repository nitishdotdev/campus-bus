import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { useAdminLive } from '../../components/admin/adminContext';
import { useEmptyPageRecovery, AsyncStatus, ConfirmDialog, Notice, PageHeader, failureText, etaText, useFocusTarget, whenText, type AdminNoticeMessage } from '../../components/admin/adminShared';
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
  busId?: number;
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

interface AssignmentOptions {
  drivers: { id: number; fullName: string; assignmentId: number | null }[];
  buses: { id: number; code: string; assignmentId: number | null }[];
  routes: { id: number; code: string; name: string }[];
}

/** Trips running now and recent history, assignment of drivers to buses and routes, and assignment endings. */
export function TripsPage() {
  const demo = useIsDemo();
  const path = usePath();
  const live = useAdminLive();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const requested = searchParams.get('new') === '1' || location.hash === '#assign';
  const direct = requested || location.pathname.endsWith('/assignments');
  const [editorOpen, setEditorOpen] = useState(direct);
  useEffect(() => {
    if (direct) setEditorOpen(true);
  }, [direct, location.key]);
  useFocusTarget('assign', requested && editorOpen);

  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);

  const [activeOffset, setActiveOffset] = useState(0);
  const ongoing = useApiData<{ items: TripRow[]; total: number }>(`/api/admin/trips?status=active&limit=${PAGE_SIZE}&offset=${activeOffset}`);
  useEmptyPageRecovery(ongoing.data?.items.length, ongoing.loading, ongoing.error, activeOffset, setActiveOffset);
  const [recentOffset, setRecentOffset] = useState(0);
  const recent = useApiData<{ items: TripRow[]; total: number }>(`/api/admin/trips?status=ended&limit=${PAGE_SIZE}&offset=${recentOffset}`);
  useEmptyPageRecovery(recent.data?.items.length, recent.loading, recent.error, recentOffset, setRecentOffset);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedSnapshot, setSelectedSnapshot] = useState<TripRow | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const selectTrip = (t: TripRow, trigger: HTMLButtonElement) => {
    detailTrigger.current = trigger;
    if (t.id === selectedId) document.getElementById('trip-detail-heading')?.focus();
    setSelectedId(t.id);
    setSelectedSnapshot(t);
  };
  const detail = [...(ongoing.data?.items ?? []), ...(recent.data?.items ?? [])].find((t) => t.id === selectedId) ?? (selectedSnapshot?.status === 'ended' ? selectedSnapshot : null);

  const options = useApiData<AssignmentOptions>('/api/admin/assignment-options');
  const paramDriver = searchParams.get('driver') ?? '';
  const paramBus = searchParams.get('bus') ?? '';
  const paramRoute = searchParams.get('route') ?? '';
  const [driverId, setDriverId] = useState(paramDriver);
  const [busId, setBusId] = useState(paramBus);
  const [routeId, setRouteId] = useState(paramRoute);
  useEffect(() => {
    setDriverId(paramDriver);
    setBusId(paramBus);
    setRouteId(paramRoute);
  }, [paramDriver, paramBus, paramRoute]);
  const [replacement, setReplacement] = useState<AssignmentRow | null>(null);
  const [saving, setSaving] = useState<'assign' | 'end' | null>(null);

  // Driver names need not be unique. Disambiguate only collisions without exposing emails.
  const duplicates = useMemo(() => {
    const driverNames = new Set<string>();
    const repeated = new Set<string>();
    for (const { fullName } of options.data?.drivers ?? []) {
      if (driverNames.has(fullName)) repeated.add(fullName);
      driverNames.add(fullName);
    }
    return repeated;
  }, [options.data]);
  const driver = options.data?.drivers.find(d => String(d.id) === driverId);
  const bus = options.data?.buses.find(b => String(b.id) === busId);
  const route = options.data?.routes.find(r => String(r.id) === routeId);
  const conflict = driver?.assignmentId && driver.assignmentId !== replacement?.id
    ? 'This driver already has an active assignment.'
    : bus?.assignmentId && bus.assignmentId !== replacement?.id ? 'This bus already has an active assignment.' : null;

  useEffect(() => {
    if (selectedId !== null) document.getElementById('trip-detail-heading')?.focus();
  }, [selectedId]);

  const resetAssignment = () => {
    setReplacement(null);
    setDriverId('');
    setBusId('');
    setRouteId('');
  };
  useEffect(() => {
    if (replacement && editorOpen) document.getElementById('assign-bus')?.focus();
  }, [replacement, editorOpen]);
  const editAssignment = (assignment: AssignmentRow) => {
    setReplacement(assignment);
    setDriverId(String(assignment.driverId));
    setBusId(String(assignment.busId));
    setRouteId(String(assignment.routeId));
    setMsg(null);
    setEditorOpen(true);
  };

  const [assignOffset, setAssignOffset] = useState(0);
  const assignments = useApiData<{ items: AssignmentRow[]; total: number }>(`/api/admin/assignments?limit=${PAGE_SIZE}&offset=${assignOffset}`);
  useEmptyPageRecovery(assignments.data?.items.length, assignments.loading, assignments.error, assignOffset, setAssignOffset);
  const invalidateAssignments = assignments.invalidate;
  const invalidateOngoing = ongoing.invalidate;
  const invalidateRecent = recent.invalidate;
  const invalidateOptions = options.invalidate;
  const refreshTransport = useCallback(() => {
    invalidateOptions(); invalidateAssignments(); invalidateOngoing(); invalidateRecent();
  }, [invalidateOptions, invalidateAssignments, invalidateOngoing, invalidateRecent]);
  useOperationUpdates('transport', refreshTransport);
  const [pendingEnd, setPendingEnd] = useState<AssignmentRow | null>(null);
  const cancelEnd = useCallback(() => setPendingEnd(null), []);

  const liveById = new Map(live.buses.map((b) => [b.busId, b] as const));
  const liveByTripId = new Map(live.buses.filter((b) => b.tripId !== null).map((b) => [b.tripId!, b] as const));

  const assign = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setMsg(null);
    if (!driver || !bus || !route) {
      setMsg({ tone: 'error', text: 'Choose a driver, a bus and a route.' });
      return;
    }
    if (conflict) {
      setMsg({ tone: 'error', text: conflict + ' Choose Replace in Assignments or pick another option.' });
      options.invalidate();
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
      setAssignOffset(0);
      assignments.invalidate();
      options.invalidate();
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
      setAssignOffset(0);
      assignments.invalidate();
      options.invalidate();
      ongoing.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const liveCells = (t: TripRow) => {
    const lb = liveByTripId.get(t.id) ?? (t.busId !== undefined ? liveById.get(t.busId) : undefined);
    return {
      nextStop: lb?.nextStopName ?? '—',
      eta: lb ? etaText(lb.etaToNextStopS, lb.etaUncertaintyS, lb.forecast?.confidence) : 'Unavailable',
      status: !live.loaded ? 'Checking…' : lb ? <StatusBadge status={live.statusOf(lb)} /> : 'Location unknown'
    };
  };

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Trips and assignments"
        lead="Drivers start and end trips from their devices."
        actions={
          <nav className="dispatch-links" aria-label="Trip sections">
            <a href="#ongoing-heading">Ongoing trips</a>
            <a href="#assignments-heading">Assignments</a>
            <a href="#recent-heading">Trip history</a>
            <Link to={path('/admin/routes#timetable')}>Manage departures →</Link>
          </nav>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <div className="admin-editor">
        <button className="admin-btn admin-btn-primary" type="button" aria-expanded={editorOpen}
          aria-controls="assignment-fields" onClick={() => setEditorOpen(open => !open)}>
          <span aria-hidden="true">{editorOpen ? '▾' : '▸'}</span>
          {replacement ? 'Replace assignment' : 'Assign a driver'}
        </button>
        <div id="assignment-fields" hidden={!editorOpen}>
          {replacement && (
            <p className="admin-muted">
              Replace {replacement.driverName}’s assignment for {replacement.busCode} on {replacement.routeCode}. End any running trip first.
            </p>
          )}
          {options.error && (
            <Notice tone="error">{options.error} <button type="button" className="admin-btn" onClick={options.reload}>Retry</button></Notice>
          )}
          <form id="assign" className="admin-form admin-toolbar" aria-label={replacement ? 'Replace assignment' : 'Create assignment'} onSubmit={assign}>
            <div className="admin-field">
              <label htmlFor="assign-driver">Driver</label>
              <select id="assign-driver" disabled={saving !== null || !options.data} required value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                <option value="">{options.data ? 'Choose…' : 'Loading…'}</option>
                {options.data?.drivers.map((d) => (
                  <option key={d.id} value={d.id}>{d.fullName}{duplicates.has(d.fullName) && ` · #${d.id}`}</option>
                ))}
              </select>
            </div>
            <div className="admin-field">
              <label htmlFor="assign-bus">Bus</label>
              <select id="assign-bus" disabled={saving !== null || !options.data} required value={busId} onChange={(e) => setBusId(e.target.value)}>
                <option value="">{options.data ? 'Choose…' : 'Loading…'}</option>
                {options.data?.buses.map((b) => (
                  <option key={b.id} value={b.id}>{b.code}</option>
                ))}
              </select>
            </div>
            <div className="admin-field">
              <label htmlFor="assign-route">Route</label>
              <select id="assign-route" disabled={saving !== null || !options.data} required value={routeId} onChange={(e) => setRouteId(e.target.value)}>
                <option value="">{options.data ? 'Choose…' : 'Loading…'}</option>
                {options.data?.routes.map((r) => (
                  <option key={r.id} value={r.id}>{r.code}</option>
                ))}
              </select>
            </div>
            <button className="admin-btn admin-btn-primary" type="submit" disabled={saving !== null || !options.data || !!options.error}>
              {saving === 'assign' ? 'Saving…' : replacement ? 'Replace assignment' : 'Assign'}
            </button>
            {replacement && <button className="admin-btn" type="button" disabled={saving !== null} onClick={resetAssignment}>Cancel replacement</button>}
          </form>
          {conflict ? <p className="dispatch-warning" role="status">{conflict} <a href="#assignments-heading">Review assignments</a></p>
            : route && <p className="dispatch-ticket" role="status">
              <strong>{driver?.fullName ?? 'Choose driver'}</strong><span>→</span>
              <strong>{bus?.code ?? 'Choose bus'}</strong><span>→</span>{route.name}
            </p>}
          {options.data && <div className="admin-row-actions">
            {!options.data.drivers.length && <Link to={path('/admin/drivers?new=1')}>Add a driver</Link>}
            {!options.data.buses.length && <Link to={path('/admin/buses?new=1')}>Add a bus</Link>}
            {!options.data.routes.length && <Link to={path('/admin/routes?new=1')}>Create a route</Link>}
          </div>}
        </div>
      </div>

      <section aria-labelledby="ongoing-heading">
        <h2 id="ongoing-heading" tabIndex={-1}>Ongoing trips</h2>
        <AsyncStatus
          loading={ongoing.loading || (ongoing.data === null && ongoing.error === null)}
          error={ongoing.error}
          empty={ongoing.data !== null && ongoing.data.items.length === 0}
        >
          No trips are running right now.
        </AsyncStatus>
        {ongoing.data && ongoing.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table directory">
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
                      <td data-label="Route">{t.routeCode}</td>
                      <td data-label="Driver">{t.driverName}</td>
                      <td data-label="Started">{whenText(t.startedAt)}</td>
                      <td data-label="Next stop">{cells.nextStop}</td>
                      <td data-label="ETA">{cells.eta}</td>
                      <td data-label="Status">{cells.status}</td>
                      <td data-label="Actions">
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
        {ongoing.data && <Pager label="ongoing trips" total={ongoing.data.total} limit={PAGE_SIZE} offset={activeOffset} onChange={setActiveOffset} />}
      </section>

      {detail && (
        <section className="admin-card" aria-labelledby="trip-detail-heading">
          <h2 id="trip-detail-heading" tabIndex={-1}>Trip details</h2>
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
        <h2 id="recent-heading" tabIndex={-1}>Recent trips</h2>
        <AsyncStatus
          loading={recent.loading || (recent.data === null && recent.error === null)}
          error={recent.error}
          empty={recent.data !== null && recent.data.items.length === 0}
        >
          No trips have ended yet.
        </AsyncStatus>
        {recent.data && recent.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table directory">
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
                    <td data-label="Ended">{whenText(t.endedAt)}</td>
                    <td data-label="Bus">{t.busCode}{t.source === 'simulated' && <> <span className="admin-badge">Simulated</span></>}</td>
                    <td data-label="Route">{t.routeCode}</td>
                    <td data-label="Driver">{t.driverName}</td>
                    <td data-label="Actions">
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
        <h2 id="assignments-heading" tabIndex={-1}>Assignments</h2>
        <AsyncStatus
          loading={assignments.loading || (assignments.data === null && assignments.error === null)}
          error={assignments.error}
          empty={assignments.data !== null && assignments.data.items.length === 0}
        >
          No assignments yet. Assign a driver above.
        </AsyncStatus>
        {assignments.data && assignments.data.items.length > 0 && (
          <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
            <table className="admin-table directory">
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
                    <td data-label="Bus">{a.busCode}</td>
                    <td data-label="Route">{a.routeCode}</td>
                    <td data-label="State"><span className="admin-badge">{a.active ? 'Active' : 'Ended'}</span></td>
                    <td data-label="Driver confirmation">{a.acknowledgedAt ? <>Accepted by driver <time dateTime={a.acknowledgedAt}>{whenText(a.acknowledgedAt)}</time></> : a.active ? 'Awaiting driver confirmation' : 'Not confirmed'}</td>
                    <td data-label="Actions" className="admin-row-actions">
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
