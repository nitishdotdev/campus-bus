import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { LiveMap, type MapStop } from '../../components/LiveMap';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, Unsupported, errText, useFocusTarget } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { ApiError, api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

interface StopDto {
  position: number;
  name: string;
  lat: number;
  lng: number;
}

interface ScheduleDto {
  id: number;
  departureTime: string;
  arrivalTime: string | null;
  direction: string | null;
  days: number[];
}

interface RouteRow {
  id: number;
  code: string;
  name: string;
  status: string;
  stops: StopDto[];
  schedules: ScheduleDto[];
}

/** One stop as typed. Coordinates stay text until they are checked, so a blank field is never sent as 0. */
interface StopDraft {
  name: string;
  lat: string;
  lng: string;
}

interface Msg {
  tone: 'success' | 'error';
  text: string;
}

type StopCheck = { ok: true; stops: { position: number; name: string; lat: number; lng: number }[] } | { ok: false; message: string };

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const MONDAY_TO_FRIDAY = [1, 2, 3, 4, 5];

/** Parses a typed coordinate. Blank, non-numeric or out-of-range input is null. */
function parseCoord(raw: string, min: number, max: number): number | null {
  const t = raw.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function toDrafts(stops: StopDto[]): StopDraft[] {
  return stops.map((s) => ({ name: s.name, lat: String(s.lat), lng: String(s.lng) }));
}

function checkStops(drafts: StopDraft[]): StopCheck {
  if (drafts.length < 2) return { ok: false, message: 'A route needs at least two stops.' };
  const stops: { position: number; name: string; lat: number; lng: number }[] = [];
  for (let i = 0; i < drafts.length; i += 1) {
    const s = drafts[i]!;
    const name = s.name.trim();
    if (!name) return { ok: false, message: `Stop ${i + 1} needs a name.` };
    const lat = parseCoord(s.lat, -90, 90);
    if (lat === null) return { ok: false, message: `Stop ${i + 1} needs a latitude from -90 to 90.` };
    const lng = parseCoord(s.lng, -180, 180);
    if (lng === null) return { ok: false, message: `Stop ${i + 1} needs a longitude from -180 to 180.` };
    stops.push({ position: i, name, lat, lng });
  }
  return { ok: true, stops };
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

/** Routes, their ordered stops, departure times, and enable or disable. */
export function RoutesPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('new-route', searchParams.get('new') === '1' || location.hash === '#new-route');

  const [offset, setOffset] = useState(0);
  const list = useApiData<{ routes: RouteRow[]; total: number }>(`/api/admin/routes?limit=${PAGE_SIZE}&offset=${offset}`);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');

  // The route being edited, always the latest copy the server returned.
  const [route, setRoute] = useState<RouteRow | null>(null);
  const routeId = route?.id ?? null;
  const [renameDraft, setRenameDraft] = useState('');
  const [drafts, setDrafts] = useState<StopDraft[]>([]);
  const [departureSettings, setDepartureSettings] = useState<Record<string, Pick<ScheduleDto, 'days' | 'arrivalTime' | 'direction'>>>({});
  const [timesDraft, setTimesDraft] = useState('');
  const [editorMsg, setEditorMsg] = useState<Msg | null>(null);
  const [pendingDisable, setPendingDisable] = useState<RouteRow | null>(null);
  const cancelDisable = useCallback(() => setPendingDisable(null), []);

  const headingRef = useRef<HTMLHeadingElement>(null);
  // Moves focus to the editor when a route is opened or created.
  useEffect(() => {
    if (routeId !== null) headingRef.current?.focus();
  }, [routeId]);

  // Stops with valid coordinates only. Memoised so the map does not refit on every keystroke elsewhere.
  const previewStops = useMemo<MapStop[]>(
    () =>
      drafts.flatMap((s) => {
        const lat = parseCoord(s.lat, -90, 90);
        const lng = parseCoord(s.lng, -180, 180);
        return lat !== null && lng !== null ? [{ name: s.name.trim() || 'Unnamed stop', lat, lng }] : [];
      }),
    [drafts]
  );

  const openEditor = (r: RouteRow) => {
    setRoute(r);
    setRenameDraft(r.name);
    setDrafts(toDrafts(r.stops));
    setTimesDraft(r.schedules.map((s) => s.departureTime).join(', '));
    setDepartureSettings(Object.fromEntries(r.schedules.map((schedule) => [schedule.departureTime, schedule])));
    setEditorMsg(null);
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const r = await api<{ route: RouteRow }>('POST', '/api/admin/routes', { code: code.trim(), name: name.trim() });
      setCode('');
      setName('');
      setMsg({ tone: 'success', text: 'Route created. Add stops, then departure times.' });
      openEditor(r.route);
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!route) return;
    setEditorMsg(null);
    try {
      const r = await api<{ route: RouteRow }>('PATCH', `/api/admin/routes/${route.id}`, { name: renameDraft.trim() });
      setRoute(r.route);
      setRenameDraft(r.route.name);
      setEditorMsg({ tone: 'success', text: 'Route name saved.' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const saveStops = async () => {
    if (!route) return;
    setEditorMsg(null);
    const checked = checkStops(drafts);
    if (!checked.ok) {
      setEditorMsg({ tone: 'error', text: checked.message });
      return;
    }
    try {
      const r = await api<{ route: RouteRow }>('PUT', `/api/admin/routes/${route.id}/stops`, { stops: checked.stops });
      setRoute(r.route);
      setDrafts(toDrafts(r.route.stops));
      setEditorMsg({ tone: 'success', text: 'Stops saved in order.' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const saveTimes = async () => {
    if (!route) return;
    setEditorMsg(null);
    const entries = timesDraft.split(',').map((t) => t.trim()).filter(Boolean);
    const bad = entries.find((t) => !CLOCK.test(t));
    if (bad) {
      setEditorMsg({ tone: 'error', text: `"${bad}" is not a departure time. Use HH:MM on a 24-hour clock, such as 08:15.` });
      return;
    }
    try {
      const r = await api<{ route: RouteRow }>('PUT', `/api/admin/routes/${route.id}/schedules`, {
        schedules: entries.map((departureTime) => ({
          departureTime,
          days: departureSettings[departureTime]?.days ?? MONDAY_TO_FRIDAY,
          arrivalTime: departureSettings[departureTime]?.arrivalTime || null,
          direction: departureSettings[departureTime]?.direction?.trim() || null
        }))
      });
      setRoute(r.route);
      setTimesDraft(r.route.schedules.map((s) => s.departureTime).join(', '));
      setEditorMsg({ tone: 'success', text: 'Departure times saved (Asia/Kolkata).' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const toggleRoute = async (r: RouteRow) => {
    setMsg(null);
    try {
      const res = await api<{ route: RouteRow }>('PATCH', `/api/admin/routes/${r.id}`, { status: r.status === 'active' ? 'disabled' : 'active' });
      setMsg({ tone: 'success', text: `Route ${r.code} ${r.status === 'active' ? 'disabled' : 'enabled'}.` });
      if (route?.id === r.id) setRoute(res.route);
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    }
  };

  const move = (i: number, d: -1 | 1) => {
    setDrafts((prev) => {
      const j = i + d;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  };
  const updateStop = (i: number, field: keyof StopDraft, value: string) =>
    setDrafts((prev) => prev.map((s, j) => (j === i ? { ...s, [field]: value } : s)));
  const removeStop = (i: number) => setDrafts((prev) => prev.filter((_, j) => j !== i));
  const addStop = () => setDrafts((prev) => [...prev, { name: '', lat: '', lng: '' }]);

  return (
    <div className="admin-page">
      <PageHeader
        title="Routes and stops"
        lead="Create routes, put their stops in order, and set departure times. Route geometry is drawn as straight legs between surveyed stops, not along roads."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <section className="admin-card" aria-labelledby="create-route-heading">
        <h2 id="create-route-heading">Create a route</h2>
        <form id="new-route" className="admin-form admin-toolbar" aria-label="Create route" onSubmit={create}>
          <div className="admin-field">
            <label htmlFor="route-code">Route code</label>
            <input id="route-code" required maxLength={30} value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <div className="admin-field">
            <label htmlFor="route-name">Name</label>
            <input id="route-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <button className="admin-btn admin-btn-primary" type="submit">Create route</button>
        </form>
      </section>

      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.routes.length === 0}
      >
        No routes yet. Create the first route above.
      </AsyncStatus>

      {list.data && list.data.routes.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Table, scroll sideways for more columns">
          <table className="admin-table">
            <caption>Routes</caption>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Stops</th>
                <th scope="col">State</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.data.routes.map((r) => (
                <tr key={r.id} aria-current={routeId === r.id ? 'true' : undefined}>
                  <th scope="row">{r.code}</th>
                  <td>{r.name}</td>
                  <td>{r.stops.length}</td>
                  <td><span className="admin-badge">{r.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                  <td className="admin-row-actions">
                    <button className="admin-btn" type="button" onClick={() => openEditor(r)}>
                      Edit<span className="sr-only"> {r.name}</span>
                    </button>
                    {r.status === 'active' ? (
                      <button className="admin-btn admin-btn-danger" type="button" onClick={() => setPendingDisable(r)}>
                        Disable<span className="sr-only"> {r.name}</span>
                      </button>
                    ) : (
                      <button className="admin-btn" type="button" onClick={() => void toggleRoute(r)}>
                        Enable<span className="sr-only"> {r.name}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && <Pager label="routes" total={list.data.total} limit={PAGE_SIZE} offset={offset} onChange={setOffset} />}

      {route && (
        <section className="admin-card" aria-labelledby="route-editor-heading">
          <h2 id="route-editor-heading" ref={headingRef} tabIndex={-1}>Edit {route.name}</h2>
          <p className="admin-muted">Route code {route.code} cannot be changed. Status: {route.status === 'active' ? 'Active' : 'Disabled'}.</p>
          {editorMsg && <Notice tone={editorMsg.tone}>{editorMsg.text}</Notice>}

          <form className="admin-form admin-toolbar" aria-label="Rename route" onSubmit={rename}>
            <div className="admin-field">
              <label htmlFor="route-rename">Route name</label>
              <input id="route-rename" required maxLength={120} value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)} />
            </div>
            <button className="admin-btn" type="submit">Save name</button>
          </form>

          <div className="admin-split">
            <div>
              <h3>Stops in order</h3>
              <p className="admin-muted">Coordinates must come from a field survey. Type them in. Placeholder demo values are unverified.</p>
              <ol className="admin-stop-list">
                {drafts.map((s, i) => (
                  <li key={i} className="admin-stop-row">
                    <label className="sr-only" htmlFor={`stop-name-${i}`}>Stop {i + 1} name</label>
                    <input id={`stop-name-${i}`} value={s.name} onChange={(e) => updateStop(i, 'name', e.target.value)} />
                    <label className="sr-only" htmlFor={`stop-lat-${i}`}>Stop {i + 1} latitude</label>
                    <input id={`stop-lat-${i}`} inputMode="decimal" value={s.lat} onChange={(e) => updateStop(i, 'lat', e.target.value)} />
                    <label className="sr-only" htmlFor={`stop-lng-${i}`}>Stop {i + 1} longitude</label>
                    <input id={`stop-lng-${i}`} inputMode="decimal" value={s.lng} onChange={(e) => updateStop(i, 'lng', e.target.value)} />
                    <button className="admin-btn" type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move stop ${i + 1} up`}>
                      <span aria-hidden="true">↑</span>
                    </button>
                    <button
                      className="admin-btn"
                      type="button"
                      onClick={() => move(i, 1)}
                      disabled={i === drafts.length - 1}
                      aria-label={`Move stop ${i + 1} down`}
                    >
                      <span aria-hidden="true">↓</span>
                    </button>
                    <button className="admin-btn admin-btn-danger" type="button" onClick={() => removeStop(i)} aria-label={`Remove stop ${i + 1}`}>
                      Remove
                    </button>
                  </li>
                ))}
              </ol>
              {drafts.length === 0 && <p className="admin-empty">No stops yet. Add at least two, in travel order.</p>}
              <div className="admin-row-actions">
                <button className="admin-btn" type="button" onClick={addStop}>Add stop</button>
                <button className="admin-btn admin-btn-primary" type="button" onClick={() => void saveStops()}>Save stops</button>
              </div>

              <div className="admin-field">
                <label htmlFor="route-times">Departure times (HH:MM, comma separated, Asia/Kolkata)</label>
                <input id="route-times" value={timesDraft} onChange={(e) => setTimesDraft(e.target.value)} />
              </div>
              {Array.from(new Set(timesDraft.split(',').map((time) => time.trim()).filter((time) => CLOCK.test(time)))).map((time) => {
                const settings = departureSettings[time] ?? { days: MONDAY_TO_FRIDAY, arrivalTime: null, direction: null };
                const update = (change: Partial<typeof settings>) => setDepartureSettings((before) =>
                  ({ ...before, [time]: { ...settings, ...change } }));
                return <fieldset key={time} className="admin-field">
                  <legend>{time} departure settings</legend>
                  <div className="admin-row-actions">
                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, index) => (
                      <label key={day}><input type="checkbox" checked={settings.days.includes(index + 1)} onChange={(event) =>
                        update({ days: event.target.checked ? [...settings.days, index + 1] : settings.days.filter((value) => value !== index + 1) })
                      } /> {day}</label>
                    ))}
                  </div>
                  <label>Expected arrival <input type="time" value={settings.arrivalTime ?? ''} onChange={(event) => update({ arrivalTime: event.target.value || null })} /></label>
                  <label>Direction <input maxLength={60} value={settings.direction ?? ''} onChange={(event) => update({ direction: event.target.value || null })} /></label>
                </fieldset>;
              })}
              <button className="admin-btn admin-btn-primary" type="button" onClick={() => void saveTimes()}>Save departure times</button>

              {route.schedules.length > 0 && <ServiceNoticeForm key={route.id} route={route} />}
              <Unsupported title="Pick a stop on the map">
                Stops are entered as typed coordinates from a survey. Clicking the map to place a stop is not available, because a guessed position would be stored as if it were surveyed.
              </Unsupported>
              <Unsupported title="Road-following route shape">
                The road path between stops is not stored, so the map draws straight legs between stops and cannot show turns along streets.
              </Unsupported>

            </div>

            <div>
              <h3>Route preview</h3>
              <LiveMap stops={previewStops} buses={[]} label="Route preview" />
              <p className="admin-muted">Only stops with valid coordinates are drawn. Legs are straight lines between stops.</p>
            </div>
          </div>
        </section>
      )}

      {pendingDisable && (
        <ConfirmDialog
          title={`Disable route ${pendingDisable.code}?`}
          message="Its current assignments end, and the route is removed from the assignment choices until it is enabled again. Disabling is refused while a trip is running on this route."
          confirmLabel="Disable route"
          danger
          onCancel={cancelDisable}
          onConfirm={() => {
            const target = pendingDisable;
            setPendingDisable(null);
            void toggleRoute(target);
          }}
        />
      )}
    </div>
  );
}

function ServiceNoticeForm({ route }: { route: RouteRow }) {
  const [schedule, setSchedule] = useState('');
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('delayed');
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form className="admin-form admin-toolbar" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setFeedback('');
      try {
        await api('PUT', `/api/admin/routes/${route.id}/service-notice`, {
          scheduleId: Number(schedule), date, status, note: note.trim() || undefined
        });
        setFeedback(status === 'clear' ? 'Service notice cleared.' : 'Service notice published.');
      } catch (error) {
        setFeedback(failureText(error));
      } finally {
        setBusy(false);
      }
    }}>
      <h3>Service delay or cancellation</h3>
      <label className="admin-field">Departure <select required value={schedule} onChange={(e) => setSchedule(e.target.value)}>
        <option value="">Choose a departure</option>
        {route.schedules.map((item) => <option key={item.id} value={item.id}>{item.departureTime} IST</option>)}
      </select></label>
      <label className="admin-field">Service date <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="admin-field">Change <select value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="delayed">Confirmed delay</option><option value="cancelled">Cancel departure</option><option value="clear">Clear notice</option>
      </select></label>
      {status !== 'clear' && <label className="admin-field">Note to passengers <input required maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
      <button className="admin-btn" disabled={busy} type="submit">Save service notice</button>
      {feedback && <p role="status">{feedback}</p>}
    </form>
  );
}
