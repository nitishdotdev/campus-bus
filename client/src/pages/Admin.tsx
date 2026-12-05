import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatKolkataDateTime, INCIDENT_LABELS, type IncidentType } from '@campusbus/shared';
import { Shell } from '../components/Shell';
import { StatusBadge } from '../components/StatusBadge';
import { LiveMap, type MapBus } from '../components/LiveMap';
import { ApiError, api } from '../lib/api';
import { useLiveBuses } from '../lib/live';
import { useApiData } from '../lib/useApiData';
import { PAGE_SIZE, Pager } from '../components/Pager';
import { TemporaryPasswordPanel } from '../components/TemporaryPassword';

const SECTIONS = [
  { to: '/admin', label: 'Fleet' },
  { to: '/admin/buses', label: 'Buses' },
  { to: '/admin/drivers', label: 'Drivers' },
  { to: '/admin/students', label: 'Students' },
  { to: '/admin/routes', label: 'Routes' },
  { to: '/admin/assignments', label: 'Assignments' },
  { to: '/admin/alerts', label: 'Alerts' }
];

export function Admin() {
  const { section = 'fleet' } = useParams();
  const title = SECTIONS.find((s) => s.to.endsWith(`/${section}`))?.label ?? 'Fleet';
  return (
    <Shell title={`Admin · ${title}`} nav={SECTIONS}>
      {section === 'buses' && <BusesSection />}
      {section === 'drivers' && <DriversSection />}
      {section === 'students' && <StudentsSection />}
      {section === 'routes' && <RoutesSection />}
      {section === 'assignments' && <AssignmentsSection />}
      {section === 'alerts' && <AlertsSection />}
      {(section === 'fleet' || !['buses', 'drivers', 'routes', 'assignments', 'alerts'].includes(section)) && <FleetSection />}
    </Shell>
  );
}

function errText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
}

interface DashboardCounts {
  buses: number;
  activeTrips: number;
  routes: number;
  drivers: number;
  users: number;
}

type CountsState = { state: 'loading' } | { state: 'ready'; value: DashboardCounts } | { state: 'unavailable' };

/** Campus totals from the server. Loading, unavailable and a genuine zero are shown differently. */
function DashboardStats() {
  const [counts, setCounts] = useState<CountsState>({ state: 'loading' });
  useEffect(() => {
    let active = true;
    const load = () =>
      api<DashboardCounts>('GET', '/api/admin/stats')
        .then((value) => active && setCounts({ state: 'ready', value }))
        .catch(() => active && setCounts({ state: 'unavailable' }));
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  const cards: { key: keyof DashboardCounts; label: string }[] = [
    { key: 'buses', label: 'Total buses' },
    { key: 'activeTrips', label: 'Active trips' },
    { key: 'routes', label: 'Total routes' },
    { key: 'drivers', label: 'Total drivers' },
    { key: 'users', label: 'Total users' }
  ];
  return (
    <dl className="stat-row" aria-label="Campus totals" aria-busy={counts.state === 'loading'}>
      {cards.map((c) => (
        <div className="card stat" key={c.key}>
          <dt>{c.label}</dt>
          <dd>
            {counts.state === 'ready' && counts.value[c.key]}
            {counts.state === 'loading' && <span className="fineprint">Loading…</span>}
            {counts.state === 'unavailable' && <span className="fineprint">Unavailable</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FleetSection() {
  const live = useLiveBuses({ kind: 'fleet' });
  const [overview, setOverview] = useState<{ openIncidents: number } | null>(null);
  useEffect(() => {
    let active = true;
    const load = () => api<{ openIncidents: number }>('GET', '/api/admin/fleet').then((r) => active && setOverview(r)).catch(() => undefined);
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  const buses: MapBus[] = useMemo(
    () => live.buses.filter((b) => b.position).map((b) => ({ id: b.busId, label: b.busCode, lat: b.position!.lat, lng: b.position!.lng, status: live.statusOf(b) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live.buses, live.connected, live.nowMs]
  );
  return (
    <div className="stack">
      <DashboardStats />
      <dl className="stat-row">
        <div className="card stat"><dt>Open incidents</dt><dd>{overview?.openIncidents ?? '–'}</dd></div>
        <div className="card stat"><dt>Live link</dt><dd>{live.connected ? 'Connected' : 'Paused'}</dd></div>
      </dl>
      <LiveMap stops={[]} buses={buses} label="Fleet map" />
      <div className="card table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
        <table>
          <caption>Buses</caption>
          <thead><tr><th scope="col">Bus</th><th scope="col">Driver</th><th scope="col">Route</th><th scope="col">Status</th><th scope="col">Last update</th></tr></thead>
          <tbody>
            {live.buses.map((b) => (
              <tr key={b.busId}>
                <th scope="row">{b.busCode}</th>
                <td>{(b as unknown as { driverName?: string | null }).driverName ?? '—'}</td>
                <td>{b.routeCode ?? '—'}</td>
                <td><StatusBadge status={live.statusOf(b)} /></td>
                <td>{b.position ? formatKolkataDateTime(b.position.receivedAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fineprint">Status uses server receipt time. A bus with no accepted fix is shown as location unknown, never placed at a guessed point.</p>
    </div>
  );
}

function BusesSection() {
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ items: { id: number; code: string; capacity: number; status: string; driverName: string | null; routeCode: string | null }[]; total: number }>(
    `/api/admin/buses?limit=${PAGE_SIZE}&offset=${offset}`
  );
  const [code, setCode] = useState('');
  const [capacity, setCapacity] = useState(40);
  const [msg, setMsg] = useState<string | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/buses', { code, capacity });
      setCode('');
      setMsg('Bus added.');
      list.reload();
    } catch (err) {
      setMsg(errText(err));
    }
  };
  const toggle = async (id: number, status: string) => {
    try {
      await api('PATCH', `/api/admin/buses/${id}`, { status: status === 'active' ? 'disabled' : 'active' });
      list.reload();
    } catch (err) {
      setMsg(errText(err));
    }
  };
  return (
    <div className="stack">
      {msg && <p className="alert" role="status">{msg}</p>}
      <form className="card form-inline" onSubmit={create} aria-label="Add bus">
        <div className="field"><label htmlFor="bus-code">Bus code</label><input id="bus-code" required maxLength={30} value={code} onChange={(e) => setCode(e.target.value)} /></div>
        <div className="field"><label htmlFor="bus-cap">Capacity</label><input id="bus-cap" type="number" min={1} max={200} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} /></div>
        <button className="btn btn-primary" type="submit">Add bus</button>
      </form>
      {list.error && <p className="alert alert-error" role="alert">{list.error}</p>}
      <div className="card table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
        <table>
          <caption>All buses</caption>
          <thead><tr><th scope="col">Code</th><th scope="col">Capacity</th><th scope="col">Driver</th><th scope="col">Route</th><th scope="col">State</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {list.data?.items.map((b) => (
              <tr key={b.id}>
                <th scope="row">{b.code}</th><td>{b.capacity}</td><td>{b.driverName ?? '—'}</td><td>{b.routeCode ?? '—'}</td><td>{b.status}</td>
                <td><button className="btn" type="button" onClick={() => toggle(b.id, b.status)} aria-label={`${b.status === 'active' ? 'Disable' : 'Enable'} bus ${b.code}`}>{b.status === 'active' ? 'Disable' : 'Enable'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager label="buses" total={list.data?.total ?? 0} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />
      </div>
    </div>
  );
}

function DriversSection() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/drivers', { fullName, email, password });
      setFullName(''); setEmail(''); setPassword('');
      setMsg('Driver account created. The driver must change the initial password at first sign-in.');
      setReload((n) => n + 1);
    } catch (err) {
      setMsg(errText(err));
    }
  };
  const [reloadKey, setReload] = useState(0);
  return (
    <div className="stack">
      <p className="fineprint">Drivers cannot register themselves. Accounts are created here.</p>
      {msg && <p className="alert" role="status">{msg}</p>}
      <form className="card form-inline" onSubmit={create} aria-label="Create driver">
        <div className="field"><label htmlFor="d-name">Full name</label><input id="d-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} /></div>
        <div className="field"><label htmlFor="d-email">Email</label><input id="d-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="field"><label htmlFor="d-pass">Initial password (10+)</label><input id="d-pass" type="password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
        <button className="btn btn-primary" type="submit">Create driver</button>
      </form>
      <AccountTable role="driver" caption="Drivers" reloadKey={reloadKey} />
    </div>
  );
}

function StudentsSection() {
  return (
    <div className="stack">
      <p className="fineprint">Students sign themselves up. Use a temporary password here if a student cannot sign in.</p>
      <AccountTable role="student" caption="Students" reloadKey={0} />
    </div>
  );
}

/**
 * Lists student or driver accounts with enable/disable and administrator-issued temporary
 * passwords. Issuing one asks for confirmation, then shows the password once.
 */
function AccountTable({ role, caption, reloadKey }: { role: 'student' | 'driver'; caption: string; reloadKey: number }) {
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ items: { id: number; fullName: string; email: string; status: string }[]; total: number }>(
    `/api/admin/users?role=${role}&limit=${PAGE_SIZE}&offset=${offset}`
  );
  const [msg, setMsg] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);
  const [localReload, setLocalReload] = useState(0);

  useEffect(() => {
    if (reloadKey > 0 || localReload > 0) list.reload();
    // list.reload is stable; this effect only reacts to the explicit reload triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey, localReload]);

  const toggle = async (id: number, status: string) => {
    try {
      await api('PATCH', `/api/admin/users/${id}`, { status: status === 'active' ? 'disabled' : 'active' });
      setLocalReload((n) => n + 1);
    } catch (err) {
      setMsg(errText(err));
    }
  };
  const issue = async (id: number, name: string) => {
    setMsg(null);
    try {
      const r = await api<{ temporaryPassword: string }>('POST', `/api/admin/users/${id}/temporary-password`, {});
      setConfirming(null);
      setIssued({ name, password: r.temporaryPassword });
      setLocalReload((n) => n + 1);
    } catch (err) {
      setConfirming(null);
      setMsg(errText(err));
    }
  };

  return (
    <>
      {msg && <p className="alert" role="status">{msg}</p>}
      {issued && (
        <TemporaryPasswordPanel
          name={issued.name}
          password={issued.password}
          onClose={() => setIssued(null)}
        />
      )}
      {list.error && <p className="alert alert-error" role="alert">{list.error}</p>}
      <div className="card table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
        <table>
          <caption>{caption}</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">State</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {list.data?.items.map((u) => (
              <tr key={u.id}>
                <th scope="row">{u.fullName}</th>
                <td>{u.email}</td>
                <td>{u.status}</td>
                <td className="row-actions">
                  <button className="btn" type="button" onClick={() => toggle(u.id, u.status)} aria-label={`${u.status === 'active' ? 'Disable' : 'Enable'} ${u.fullName}`}>
                    {u.status === 'active' ? 'Disable' : 'Enable'}
                  </button>
                  {confirming === u.id ? (
                    <>
                      <button className="btn btn-danger" type="button" onClick={() => issue(u.id, u.fullName)} aria-label={`Confirm issue temporary password for ${u.fullName}`}>
                        Confirm reset
                      </button>
                      <button className="btn" type="button" onClick={() => setConfirming(null)}>Cancel</button>
                    </>
                  ) : (
                    <button className="btn" type="button" onClick={() => setConfirming(u.id)} aria-label={`Issue temporary password for ${u.fullName}`}>
                      Temporary password
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {confirming !== null && (
          <p className="fineprint" role="status">
            This ends every active session for the account and requires a new password at sign-in.
          </p>
        )}
        {list.data && list.data.items.length === 0 && <p className="empty">No {role} accounts yet.</p>}
        <Pager label={caption.toLowerCase()} total={list.data?.total ?? 0} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />
      </div>
    </>
  );
}

interface StopForm { name: string; lat: string; lng: string }
interface RouteRow { id: number; code: string; name: string; status: string; stops: { position: number; name: string; lat: number; lng: number }[]; schedules: { id: number; departureTime: string; days: number[] }[] }

function RoutesSection() {
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ routes: RouteRow[]; total: number }>(`/api/admin/routes?limit=${PAGE_SIZE}&offset=${offset}`);
  const [selected, setSelected] = useState<number | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const route = list.data?.routes.find((r) => r.id === selected) ?? null;
  const [stops, setStops] = useState<StopForm[]>([]);
  const [times, setTimes] = useState('');

  useEffect(() => {
    if (route) {
      setStops(route.stops.map((s) => ({ name: s.name, lat: String(s.lat), lng: String(s.lng) })));
      setTimes(route.schedules.map((s) => s.departureTime).join(', '));
    }
  }, [route?.id, list.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ route: RouteRow }>('POST', '/api/admin/routes', { code, name });
      setCode(''); setName(''); setSelected(r.route.id);
      setMsg('Route created. Add stops, then schedules.');
      list.reload();
    } catch (err) { setMsg(errText(err)); }
  };
  const saveStops = async () => {
    if (!route) return;
    try {
      const payload = stops.map((s, i) => ({ position: i, name: s.name.trim(), lat: Number(s.lat), lng: Number(s.lng) }));
      await api('PUT', `/api/admin/routes/${route.id}/stops`, { stops: payload });
      setMsg('Stops saved in order.');
      list.reload();
    } catch (err) { setMsg(errText(err)); }
  };
  const saveTimes = async () => {
    if (!route) return;
    try {
      const schedules = times.split(',').map((t) => t.trim()).filter(Boolean).map((departureTime) => ({ departureTime, days: [1, 2, 3, 4, 5] }));
      await api('PUT', `/api/admin/routes/${route.id}/schedules`, { schedules });
      setMsg('Departure times saved (Monday to Friday, Asia/Kolkata).');
      list.reload();
    } catch (err) { setMsg(errText(err)); }
  };
  const move = (i: number, d: -1 | 1) => {
    setStops((prev) => {
      const next = [...prev];
      const j = i + d;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  };
  const toggleRoute = async (r: RouteRow) => {
    try { await api('PATCH', `/api/admin/routes/${r.id}`, { status: r.status === 'active' ? 'disabled' : 'active' }); list.reload(); }
    catch (err) { setMsg(errText(err)); }
  };

  return (
    <div className="stack">
      {msg && <p className="alert" role="status">{msg}</p>}
      <form className="card form-inline" onSubmit={create} aria-label="Create route">
        <div className="field"><label htmlFor="r-code">Route code</label><input id="r-code" required maxLength={30} value={code} onChange={(e) => setCode(e.target.value)} /></div>
        <div className="field"><label htmlFor="r-name">Name</label><input id="r-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <button className="btn btn-primary" type="submit">Create route</button>
      </form>
      <div className="card table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
        <table>
          <caption>Routes</caption>
          <thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Stops</th><th scope="col">State</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {list.data?.routes.map((r) => (
              <tr key={r.id} aria-selected={selected === r.id}>
                <th scope="row">{r.code}</th><td>{r.name}</td><td>{r.stops.length}</td><td>{r.status}</td>
                <td className="row-actions">
                  <button className="btn" type="button" onClick={() => setSelected(r.id)}>Edit<span className="sr-only"> {r.name}</span></button>
                  <button className="btn" type="button" onClick={() => toggleRoute(r)}>{r.status === 'active' ? 'Disable' : 'Enable'}<span className="sr-only"> {r.name}</span></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager label="routes" total={list.data?.total ?? 0} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />
      </div>
      {route && (
        <section className="card" aria-labelledby="edit-route">
          <h2 id="edit-route">Edit {route.name}</h2>
          <h3>Stops in order</h3>
          <p className="fineprint">Coordinates must be surveyed. Placeholder demo values are unverified.</p>
          <ol className="stop-editor">
            {stops.map((s, i) => (
              <li key={i} className="stop-row">
                <label className="sr-only" htmlFor={`stop-name-${i}`}>Stop {i + 1} name</label>
                <input id={`stop-name-${i}`} value={s.name} onChange={(e) => setStops((p) => p.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <label className="sr-only" htmlFor={`stop-lat-${i}`}>Stop {i + 1} latitude</label>
                <input id={`stop-lat-${i}`} inputMode="decimal" value={s.lat} onChange={(e) => setStops((p) => p.map((x, j) => (j === i ? { ...x, lat: e.target.value } : x)))} />
                <label className="sr-only" htmlFor={`stop-lng-${i}`}>Stop {i + 1} longitude</label>
                <input id={`stop-lng-${i}`} inputMode="decimal" value={s.lng} onChange={(e) => setStops((p) => p.map((x, j) => (j === i ? { ...x, lng: e.target.value } : x)))} />
                <button className="btn" type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move stop ${i + 1} up`}>↑</button>
                <button className="btn" type="button" onClick={() => move(i, 1)} disabled={i === stops.length - 1} aria-label={`Move stop ${i + 1} down`}>↓</button>
                <button className="btn btn-danger" type="button" onClick={() => setStops((p) => p.filter((_, j) => j !== i))} aria-label={`Remove stop ${i + 1}`}>Remove</button>
              </li>
            ))}
          </ol>
          <div className="cta-row">
            <button className="btn" type="button" onClick={() => setStops((p) => [...p, { name: '', lat: '', lng: '' }])}>Add stop</button>
            <button className="btn btn-primary" type="button" onClick={saveStops}>Save stops</button>
          </div>
          <div className="field">
            <label htmlFor="times">Departure times (HH:MM, comma separated)</label>
            <input id="times" value={times} onChange={(e) => setTimes(e.target.value)} />
          </div>
          <button className="btn btn-primary" type="button" onClick={saveTimes}>Save times</button>
        </section>
      )}
    </div>
  );
}

function AssignmentsSection() {
  const [offset, setOffset] = useState(0);
  const list = useApiData<{ items: { id: number; active: boolean; driverName: string; busCode: string; routeCode: string }[]; total: number }>(
    `/api/admin/assignments?limit=${PAGE_SIZE}&offset=${offset}`
  );
  const drivers = useApiData<{ items: { id: number; fullName: string; status: string }[] }>('/api/admin/users?role=driver');
  const buses = useApiData<{ items: { id: number; code: string; status: string }[] }>('/api/admin/buses');
  const routes = useApiData<{ routes: { id: number; code: string; status: string }[] }>('/api/admin/routes');
  const [driverId, setDriverId] = useState('');
  const [busId, setBusId] = useState('');
  const [routeId, setRouteId] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/assignments', { driverId: Number(driverId), busId: Number(busId), routeId: Number(routeId) });
      setMsg('Assignment created.');
      list.reload();
    } catch (err) { setMsg(errText(err)); }
  };
  const end = async (id: number) => {
    try { await api('PATCH', `/api/admin/assignments/${id}`, { active: false }); list.reload(); }
    catch (err) { setMsg(errText(err)); }
  };
  return (
    <div className="stack">
      {msg && <p className="alert" role="status">{msg}</p>}
      <form className="card form-inline" onSubmit={create} aria-label="Create assignment">
        <div className="field"><label htmlFor="a-driver">Driver</label>
          <select id="a-driver" required value={driverId} onChange={(e) => setDriverId(e.target.value)}>
            <option value="">Choose…</option>
            {drivers.data?.items.filter((d) => d.status === 'active').map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
          </select></div>
        <div className="field"><label htmlFor="a-bus">Bus</label>
          <select id="a-bus" required value={busId} onChange={(e) => setBusId(e.target.value)}>
            <option value="">Choose…</option>
            {buses.data?.items.filter((b) => b.status === 'active').map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}
          </select></div>
        <div className="field"><label htmlFor="a-route">Route</label>
          <select id="a-route" required value={routeId} onChange={(e) => setRouteId(e.target.value)}>
            <option value="">Choose…</option>
            {routes.data?.routes.filter((r) => r.status === 'active').map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
          </select></div>
        <button className="btn btn-primary" type="submit">Assign</button>
      </form>
      <div className="card table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
        <table>
          <caption>Assignments</caption>
          <thead><tr><th scope="col">Driver</th><th scope="col">Bus</th><th scope="col">Route</th><th scope="col">State</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {list.data?.items.map((a) => (
              <tr key={a.id}>
                <th scope="row">{a.driverName}</th><td>{a.busCode}</td><td>{a.routeCode}</td><td>{a.active ? 'Active' : 'Ended'}</td>
                <td>{a.active && <button className="btn" type="button" onClick={() => end(a.id)} aria-label={`End assignment of ${a.driverName}`}>End</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager label="assignments" total={list.data?.total ?? 0} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />
      </div>
    </div>
  );
}

function AlertsSection() {
  const [incidentOffset, setIncidentOffset] = useState(0);
  const [announcementOffset, setAnnouncementOffset] = useState(0);
  const incidents = useApiData<{ items: { id: number; type: IncidentType; busCode: string; reportedBy: string; note: string | null; createdAt: string }[]; total: number }>(
    `/api/admin/incidents?status=open&limit=${PAGE_SIZE}&offset=${incidentOffset}`
  );
  const announcements = useApiData<{ items: { id: number; title: string; body: string; severity: string; published: boolean; createdAt: string }[]; total: number }>(
    `/api/admin/announcements?limit=${PAGE_SIZE}&offset=${announcementOffset}`
  );
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [severity, setSeverity] = useState<'info' | 'alert'>('info');
  const [msg, setMsg] = useState<string | null>(null);

  const resolve = async (id: number) => {
    try { await api('PATCH', `/api/admin/incidents/${id}`, { status: 'resolved' }); incidents.reload(); }
    catch (err) { setMsg(errText(err)); }
  };
  const post = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/announcements', { title, body, severity });
      setTitle(''); setBody('');
      setMsg('Announcement published.');
      announcements.reload();
    } catch (err) { setMsg(errText(err)); }
  };
  const togglePublish = async (id: number, published: boolean) => {
    try { await api('PATCH', `/api/admin/announcements/${id}`, { published: !published }); announcements.reload(); }
    catch (err) { setMsg(errText(err)); }
  };
  return (
    <div className="stack">
      {msg && <p className="alert" role="status">{msg}</p>}
      <section aria-labelledby="open-incidents">
        <h2 id="open-incidents">Open incidents</h2>
        {incidents.data?.items.length === 0 && <p className="empty">No open incidents.</p>}
        <ul className="stack">
          {incidents.data?.items.map((i) => (
            <li key={i.id} className="card card-alert">
              <p><strong>{INCIDENT_LABELS[i.type]}</strong> · {i.busCode} · reported by {i.reportedBy}</p>
              {i.note && <p>{i.note}</p>}
              <p className="muted"><time dateTime={i.createdAt}>{formatKolkataDateTime(i.createdAt)}</time></p>
              <button className="btn" type="button" onClick={() => resolve(i.id)}>Mark resolved<span className="sr-only"> incident {i.id}</span></button>
            </li>
          ))}
        </ul>
        <Pager label="open incidents" total={incidents.data?.total ?? 0} limit={PAGE_SIZE} offset={incidentOffset} onChange={setIncidentOffset} />
      </section>
      <form className="card" onSubmit={post} aria-labelledby="new-announcement">
        <h2 id="new-announcement">New announcement</h2>
        <div className="field"><label htmlFor="an-title">Title</label><input id="an-title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field"><label htmlFor="an-body">Message</label><textarea id="an-body" required maxLength={2000} rows={3} value={body} onChange={(e) => setBody(e.target.value)} /></div>
        <div className="field"><label htmlFor="an-sev">Severity</label>
          <select id="an-sev" value={severity} onChange={(e) => setSeverity(e.target.value as 'info' | 'alert')}><option value="info">Info</option><option value="alert">Alert</option></select></div>
        <button className="btn btn-primary" type="submit">Publish</button>
      </form>
      <section aria-labelledby="all-announcements">
        <h2 id="all-announcements">Announcements</h2>
        <ul className="stack">
          {announcements.data?.items.map((a) => (
            <li key={a.id} className="card">
              <p><strong>{a.title}</strong> · {a.severity} · {a.published ? 'Published' : 'Hidden'}</p>
              <button className="btn" type="button" onClick={() => togglePublish(a.id, a.published)}>{a.published ? 'Hide' : 'Publish'}<span className="sr-only"> {a.title}</span></button>
            </li>
          ))}
        </ul>
        <Pager label="announcements" total={announcements.data?.total ?? 0} limit={PAGE_SIZE} offset={announcementOffset} onChange={setAnnouncementOffset} />
      </section>
      <p className="fineprint"><Link to="/admin">Back to fleet</Link></p>
    </div>
  );
}

