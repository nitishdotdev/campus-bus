import { usePath } from '../../lib/rolePath';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useBeforeUnload, useBlocker, useLocation, useSearchParams } from 'react-router-dom';
import { NewRouteBuilder } from '../../components/admin/NewRouteBuilder';
import { ExistingStopPlaceLookup } from '../../components/admin/StopPlaceLookup';
import { StopSurvey } from '../../components/admin/StopSurvey';
import { RoutePreview } from '../../components/admin/RoutePreview';
import { checkStops, type StopDraft, type PositionedStop } from '../../lib/routeStops';
import { AsyncStatus, ConfirmDialog, Notice, PageHeader, failureText, useFocusTarget, type AdminNoticeMessage } from '../../components/admin/adminShared';
import { PAGE_SIZE, Pager } from '../../components/Pager';
import { useOperationUpdates } from '../../lib/live';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';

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
  stops: PositionedStop[];
  schedules: ScheduleDto[];
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const MONDAY_TO_FRIDAY = [1, 2, 3, 4, 5];

function toDrafts(stops: PositionedStop[]): StopDraft[] {
  return stops.map((s) => ({ ...(s.id == null ? {} : { id: s.id }), name: s.name, lat: String(s.lat), lng: String(s.lng) }));
}

/** Routes, their ordered stops, departure times, and enable or disable. */
export function RoutesPage() {
  const path = usePath();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  useFocusTarget('new-route', searchParams.get('new') === '1' || location.hash === '#new-route');

  useEffect(() => {
    if (location.hash === '#timetable') document.getElementById('timetable')?.focus();
  }, [location.hash]);

  const [offset, setOffset] = useState(0);
  const list = useApiData<{ routes: RouteRow[]; total: number }>(`/api/admin/routes?limit=${PAGE_SIZE}&offset=${offset}`);
  useOperationUpdates('transport', list.invalidate);
  const [pin, setPin] = useState<StopDraft | null>(null);
  const [newTime, setNewTime] = useState('');
  const [msg, setMsg] = useState<AdminNoticeMessage | null>(null);
  const [newRouteDirty, setNewRouteDirty] = useState(false);

  // The route being edited, always the latest copy the server returned.
  const [route, setRoute] = useState<RouteRow | null>(null);
  const routeId = route?.id ?? null;
  const [renameDraft, setRenameDraft] = useState('');
  const [drafts, setDrafts] = useState<StopDraft[]>([]);
  const pinIndex = pin ? drafts.indexOf(pin) : -1;
  const [departureSettings, setDepartureSettings] = useState<Record<string, Pick<ScheduleDto, 'days' | 'arrivalTime' | 'direction'>>>({});
  const [timesDraft, setTimesDraft] = useState('');
  const [editorMsg, setEditorMsg] = useState<AdminNoticeMessage | null>(null);
  const [removedDepartures, setRemovedDepartures] = useState<string[]>([]);
  const [pendingDisable, setPendingDisable] = useState<RouteRow | null>(null);
  const [switchTo, setSwitchTo] = useState<{ row: RouteRow; timetable: boolean } | null>(null);
  const [saving, setSaving] = useState<'create' | 'name' | 'stops' | 'times' | 'status' | null>(null);
  const savedTimes = route?.schedules.map((schedule) => schedule.departureTime) ?? [];
  const editorDirty = route !== null && (
    !!newTime || renameDraft !== route.name ||
    JSON.stringify(drafts) !== JSON.stringify(toDrafts(route.stops)) ||
    timesDraft !== savedTimes.join(', ') ||
    route.schedules.some(({ departureTime, days, arrivalTime, direction }) => {
      const draft = departureSettings[departureTime];
      return draft && (draft.arrivalTime !== arrivalTime || draft.direction !== direction ||
        [...draft.days].sort().join(',') !== [...days].sort().join(','));
    })
  );
  const dirty = editorDirty || newRouteDirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    (dirty || saving !== null) && currentLocation.pathname !== nextLocation.pathname
  );
  useBeforeUnload(useCallback((event) => {
    if (dirty || saving !== null) {
      event.preventDefault();
      event.returnValue = true;
    }
  }, [dirty, saving]));

  const cancelDisable = useCallback(() => setPendingDisable(null), []);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const timesRef = useRef<HTMLInputElement>(null);
  const focusTimes = useRef(false);
  useEffect(() => {
    if (routeId !== null) (focusTimes.current ? timesRef : headingRef).current?.focus();
  }, [routeId]);

  const requestEditor = (row: RouteRow, timetable = false) => {
    if (routeId === row.id) (timetable ? timesRef : headingRef).current?.focus();
    else if (editorDirty) setSwitchTo({ row, timetable });
    else openEditor(row, timetable);
  };

  const openEditor = (r: RouteRow, timetable = false) => {
    focusTimes.current = timetable;
    setRoute(r);
    setNewTime('');
    setPin(null);
    setRenameDraft(r.name);
    setDrafts(toDrafts(r.stops));
    setTimesDraft(r.schedules.map((s) => s.departureTime).join(', '));
    setDepartureSettings(Object.fromEntries(r.schedules.map((schedule) => [schedule.departureTime, schedule])));
    setEditorMsg(null);
  };

  const create = async (name: string, stops: PositionedStop[]) => {
    if (saving || editorDirty) return false;
    setSaving('create');
    setMsg(null);
    try {
      const r = await api<{ route: RouteRow }>('POST', '/api/admin/routes', { name, stops });
      setMsg({ tone: 'success', text: `Route ${r.route.code} created with ${r.route.stops.length} stops. You can now add departure times.` });
      openEditor(r.route);
      list.reload();
      return true;
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
      return false;
    } finally {
      setSaving(null);
    }
  };

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!route || saving) return;
    setEditorMsg(null);
    setSaving('name');
    try {
      const r = await api<{ route: RouteRow }>('PATCH', `/api/admin/routes/${route.id}`, { name: renameDraft.trim() });
      setRoute(r.route);
      setRenameDraft(r.route.name);
      setEditorMsg({ tone: 'success', text: 'Route name saved.' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const saveStops = async () => {
    if (!route || saving) return;
    setEditorMsg(null);
    const checked = checkStops(drafts);
    if (!checked.ok) {
      setEditorMsg({ tone: 'error', text: checked.message });
      return;
    }
    setSaving('stops');
    try {
      const r = await api<{ route: RouteRow }>('PUT', `/api/admin/routes/${route.id}/stops`, { stops: checked.stops });
      setRoute(r.route);
      setDrafts(toDrafts(r.route.stops));
      setEditorMsg({ tone: 'success', text: 'Stops saved in order.' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const saveTimes = async (confirmed = false) => {
    if (!route || saving) return;
    setEditorMsg(null);
    const entries = timesDraft.split(',').map((t) => t.trim()).filter(Boolean);
    const bad = entries.find((t) => !CLOCK.test(t));
    if (bad) {
      setEditorMsg({ tone: 'error', text: `"${bad}" is not a departure time. Use HH:MM on a 24-hour clock, such as 08:15.` });
      return;
    }
    if (new Set(entries).size !== entries.length || entries.length > 50) {
      setEditorMsg({ tone: 'error', text: 'Use up to 50 distinct departure times.' });
      return;
    }
    const missingDays = entries.find((time) => departureSettings[time]?.days.length === 0);
    if (missingDays) {
      setEditorMsg({ tone: 'error', text: `Select at least one service day for ${missingDays}.` });
      return;
    }
    if (newTime) {
      setEditorMsg({ tone: 'error', text: 'Add the new departure or clear its time before saving.' });
      return;
    }
    const removed = savedTimes.filter(time => !entries.includes(time));
    if (removed.length && !confirmed) {
      setRemovedDepartures(removed);
      return;
    }
    setSaving('times');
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
      setDepartureSettings(Object.fromEntries(r.route.schedules.map((schedule) => [schedule.departureTime, schedule])));
      setEditorMsg({ tone: 'success', text: 'Departure times saved (Asia/Kolkata).' });
      list.reload();
    } catch (err) {
      setEditorMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
    }
  };

  const toggleRoute = async (r: RouteRow) => {
    if (saving) return;
    setSaving('status');
    setMsg(null);
    try {
      const res = await api<{ route: RouteRow }>('PATCH', `/api/admin/routes/${r.id}`, { status: r.status === 'active' ? 'disabled' : 'active' });
      setMsg({ tone: 'success', text: `Route ${r.code} ${r.status === 'active' ? 'disabled' : 'enabled'}.` });
      if (route?.id === r.id) setRoute(res.route);
      list.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: failureText(err) });
    } finally {
      setSaving(null);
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
  const updateStop = (i: number, field: 'name' | 'lat' | 'lng', value: string) =>
    setDrafts((prev) => prev.map((s, j) => (j === i ? { ...s, [field]: value } : s)));
  const removeStop = (i: number) => setDrafts((prev) => prev.filter((_, j) => j !== i));
  const addStop = () => setDrafts((prev) => [...prev, { name: '', lat: '', lng: '' }]);

  return (
    <div className="admin-page admin-management">
      <PageHeader
        title="Routes and stops"
        lead="Create routes, put their stops in order, and set departure times."
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <nav className="dispatch-links" aria-label="Route tools">
        <a href="#new-route">Create route</a>
        <a href="#timetable">Routes &amp; schedules</a>
        {route && <a href="#route-times">Edit departures · {route.code}</a>}
      </nav>
      <section className="admin-card" aria-labelledby="create-route-heading">
        <h2 id="create-route-heading">Create a route</h2>
        <NewRouteBuilder knownStops={list.data?.routes.flatMap(r => r.stops.map(s => ({
          name: s.name, lat: s.lat, lng: s.lng, route: r.name
        }))) ?? []} busy={saving !== null} creating={saving === 'create'} editorDirty={editorDirty}
          onDirtyChange={setNewRouteDirty} onCreate={create} />
      </section>

      <h2 id="timetable" tabIndex={-1}>Departure board · IST</h2>
      <AsyncStatus
        loading={list.loading || (list.data === null && list.error === null)}
        error={list.error}
        empty={list.data !== null && list.data.routes.length === 0}
      >
        No routes yet. Create the first route above.
      </AsyncStatus>

      {list.data && list.data.routes.length > 0 && (
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label="Routes, scroll sideways for more columns">
          <table className="admin-table">
            <caption>Routes</caption>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Name</th>
                <th scope="col">Stops</th>
                <th scope="col">Departures</th>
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
                  <td>
                    <button className="dispatch-time" type="button" disabled={saving !== null}
                      onClick={() => requestEditor(r, true)}>
                      <span className="sr-only">Schedule for {r.name}: </span>
                      {r.schedules.length ? r.schedules.slice(0, 3).map(item => item.departureTime).join(' · ') : '+ Set times'}
                      {r.schedules.length > 3 && ` +${r.schedules.length - 3}`}
                    </button>
                  </td>
                  <td><span className="admin-badge">{r.status === 'active' ? 'Active' : 'Disabled'}</span></td>
                  <td className="admin-row-actions">
                    <button className="admin-btn" type="button" disabled={saving !== null} onClick={() => requestEditor(r)}>
                      Edit<span className="sr-only"> {r.name}</span>
                    </button>
                    {r.status === 'active' ? (
                      <button className="admin-btn admin-btn-danger" type="button" disabled={saving !== null} onClick={() => setPendingDisable(r)}>
                        Disable<span className="sr-only"> {r.name}</span>
                      </button>
                    ) : (
                      <button className="admin-btn" type="button" disabled={saving !== null} onClick={() => void toggleRoute(r)}>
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
          {editorDirty && <p className="admin-muted">Unsaved route changes. Save each section you edited.</p>}
          {editorMsg && <Notice tone={editorMsg.tone}>{editorMsg.text}</Notice>}

          <nav className="dispatch-links" aria-label="Route editor">
            <a href="#route-times">Departure settings</a>
            {route.status === 'active' && <Link to={path(`/admin/trips?route=${route.id}#assign`)}>Assign a bus →</Link>}
          </nav>
          <form className="admin-toolbar" aria-label="Rename route" onSubmit={rename}>
            <div className="admin-field">
              <label htmlFor="route-rename">Route name</label>
              <input id="route-rename" disabled={saving !== null} required maxLength={120} value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)} />
            </div>
            <button className="admin-btn" type="submit" disabled={saving !== null}>{saving === 'name' ? 'Saving name…' : 'Save name'}</button>
          </form>

          <div className="admin-split">
            <div>
              <h3>Stops in order</h3>
              <p className="admin-muted">Use verified stop coordinates. Placeholder demo values are unverified.</p>
              <ol className="admin-stop-list">
                {drafts.map((s, i) => (
                  <li key={s.id != null ? `id-${s.id}` : `idx-${i}`} className="admin-stop-row">
                    <fieldset disabled={saving !== null} className="admin-stop-fields">
                      <legend>Stop {i + 1}</legend>
                      <div className="admin-field admin-stop-name">
                        <label htmlFor={`stop-name-${i}`}>Stop {i + 1} name</label>
                        <input id={`stop-name-${i}`} maxLength={120} required value={s.name} onChange={(e) => updateStop(i, 'name', e.target.value)} />
                      </div>
                      <ExistingStopPlaceLookup key={`${route.id}-${s.id != null ? `id-${s.id}` : `idx-${i}`}`} query={s.name}
                        disabled={saving !== null} label={`Stop ${i + 1}`} onSelect={(match) => {
                          // Do not change a saving form or announce a selection for a stale draft.
                          if (saving !== null || drafts[i] !== s) return;
                          setDrafts((previous) => previous.map((row, j) => j === i && row === s
                            ? { ...row, lat: String(match.lat), lng: String(match.lng) } : row));
                          setEditorMsg({ tone: 'success', text: `Place selected: ${match.label}. Save stops to apply.` });
                          document.getElementById(`stop-name-${i}`)?.focus();
                        }} />
                      <div className="admin-field">
                        <label htmlFor={`stop-lat-${i}`}>Latitude</label>
                        <input id={`stop-lat-${i}`} inputMode="decimal" required value={s.lat} onChange={(e) => updateStop(i, 'lat', e.target.value)} />
                      </div>
                      <div className="admin-field">
                        <label htmlFor={`stop-lng-${i}`}>Longitude</label>
                        <input id={`stop-lng-${i}`} inputMode="decimal" required value={s.lng} onChange={(e) => updateStop(i, 'lng', e.target.value)} />
                      </div>
                      {import.meta.env.VITE_FIELD_SURVEY === 'true' && saving === null && (
                        <StopSurvey
                          key={`${route.id}-${s.id != null ? `id-${s.id}` : `idx-${i}`}-${s.lat}-${s.lng}`}
                          confirm={(lat, lng) => {
                            if (saving !== null || drafts[i] !== s) return;
                            setDrafts((previous) => previous.map((row, j) => j === i && row === s
                              ? { ...row, lat, lng } : row));
                            setEditorMsg({ tone: 'success', text: `Surveyed coordinates captured for stop ${i + 1}. Save stops to apply.` });
                          }}
                        />
                      )}
                      <div className="admin-row-actions">
                        <button className="admin-btn" type="button" aria-pressed={pinIndex === i} onClick={() => {
                          setPin(s);
                          document.getElementById('edit-stop-map')?.focus();
                        }}>Map pin</button>
                        <button className="admin-btn" type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move stop ${i + 1} up`}>↑</button>
                        <button className="admin-btn" type="button" onClick={() => move(i, 1)} disabled={i === drafts.length - 1} aria-label={`Move stop ${i + 1} down`}>↓</button>
                        <button className="admin-btn admin-btn-danger" type="button" onClick={() => removeStop(i)} aria-label={`Remove stop ${i + 1}`}>Remove</button>
                      </div>
                    </fieldset>
                  </li>
                ))}
              </ol>
              {drafts.length === 0 && <p className="admin-empty">No stops yet. Add at least two, in travel order.</p>}
              <div className="admin-row-actions">
                <button className="admin-btn" type="button" disabled={saving !== null || drafts.length >= 200} onClick={addStop}>Add stop</button>
                <button className="admin-btn admin-btn-primary" type="button" disabled={saving !== null} onClick={() => void saveStops()}>{saving === 'stops' ? 'Saving stops…' : 'Save stops'}</button>
              </div>

            </div>
            <div id="edit-stop-map" className="route-pin-panel" tabIndex={-1}>
              <h3>Route preview</h3>
              {pinIndex >= 0 && <p className="dispatch-warning" role="status">Tap the map to move stop {pinIndex + 1}.{' '}
                <button type="button" className="admin-btn" onClick={() => setPin(null)}>Cancel pin</button>
              </p>}
              <RoutePreview key={route.id} drafts={drafts} label="Route preview" disabled={saving !== null}
                pinEditor={{ count: drafts.length, target: pinIndex, place: (index, point) => {
                  if (saving || !drafts[index]) return;
                  setDrafts(prev => prev.map((stop, i) => index === i
                    ? { ...stop, lat: point.lat.toFixed(6), lng: point.lng.toFixed(6) } : stop));
                  setPin(null);
                  setEditorMsg({ tone: 'success', text: `Pin moved for stop ${index + 1}. Save stops to apply.` });
                } }} />
            </div>
          </div>
          <section className="dispatch-timetable">
              <h3>Departure settings · IST</h3>
              <div className="admin-toolbar">
                <label className="admin-field">New departure
                  <input type="time" disabled={saving !== null} value={newTime} onChange={e => setNewTime(e.target.value)} />
                </label>
                <button type="button" className="admin-btn" disabled={saving !== null || !CLOCK.test(newTime)}
                  onClick={() => {
                    const entries = timesDraft.split(',').map(value => value.trim()).filter(Boolean);
                    if (entries.includes(newTime) || entries.length >= 50) {
                      setEditorMsg({ tone: 'error', text: 'Use up to 50 distinct departure times.' });
                      return;
                    }
                    setTimesDraft([...entries, newTime].sort().join(', '));
                    setNewTime('');
                    setEditorMsg(null);
                  }}>Add departure</button>
              </div>
              <div className="admin-field">
                <label htmlFor="route-times">Departure times (HH:MM, comma separated, Asia/Kolkata)</label>
                <input id="route-times" ref={timesRef} disabled={saving !== null} value={timesDraft} onChange={(e) => setTimesDraft(e.target.value)} />
              </div>
              {Array.from(new Set(timesDraft.split(',').map((time) => time.trim()).filter((time) => CLOCK.test(time)))).map((time) => {
                const settings = departureSettings[time] ?? { days: MONDAY_TO_FRIDAY, arrivalTime: null, direction: null };
                const update = (change: Partial<typeof settings>) => setDepartureSettings((before) =>
                  ({ ...before, [time]: { ...settings, ...change } }));
                return <fieldset key={time} disabled={saving !== null} className="admin-field">
                  <legend>{time} departure settings</legend>
                  <button className="admin-btn" type="button" aria-label={`Remove departure ${time}`}
                    onClick={() => setTimesDraft(timesDraft.split(',').map(t => t.trim()).filter(t => t && t !== time).join(', '))}>Remove</button>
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
              <button className="admin-btn admin-btn-primary" type="button" disabled={saving !== null} onClick={() => void saveTimes()}>{saving === 'times' ? 'Saving departure times…' : 'Save departure times'}</button>

              {route.schedules.length > 0 && <ServiceNoticeForm key={route.id} route={route} />}
          </section>
        </section>
      )}

      {blocker.state === 'blocked' && (saving ? (
        <ConfirmDialog
          title="Route save in progress"
          message="Wait for the save to finish before leaving."
          confirmLabel="Stay on this page"
          onCancel={blocker.reset}
          onConfirm={blocker.reset}
        />
      ) : (
        <ConfirmDialog
          title="Discard unsaved route changes?"
          message="Your unsaved changes will be lost if you leave."
          confirmLabel="Discard and leave"
          danger
          onCancel={blocker.reset}
          onConfirm={blocker.proceed}
        />
      ))}
      {switchTo && (
        <ConfirmDialog
          title="Discard unsaved route changes?"
          message={`Your unsaved changes will be lost if you open ${switchTo.row.name}.`}
          confirmLabel="Discard and open route"
          danger
          onCancel={() => setSwitchTo(null)}
          onConfirm={() => {
            openEditor(switchTo.row, switchTo.timetable);
            setSwitchTo(null);
          }}
        />
      )}
      {removedDepartures.length > 0 && route && (
        <ConfirmDialog
          title={`Remove departures from ${route.code}?`}
          message={`The following departures will disappear from the timetable on all service days: ${removedDepartures.join(', ')} IST.`}
          confirmLabel="Remove and save"
          danger
          onCancel={() => setRemovedDepartures([])}
          onConfirm={() => {
            setRemovedDepartures([]);
            void saveTimes(true);
          }}
        />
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
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="admin-form admin-toolbar" onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      if (!route.schedules.some(item => String(item.id) === schedule)) {
        setFeedback({ text: 'Choose a current departure.', error: true });
        return;
      }
      setBusy(true);
      setFeedback(null);
      try {
        await api('PUT', `/api/admin/routes/${route.id}/service-notice`, {
          scheduleId: Number(schedule), date, status, note: note.trim() || undefined
        });
        setFeedback({ text: status === 'clear' ? 'Service notice cleared.' : 'Service notice published.' });
        setNote('');
        setDate('');
        if (status === 'clear') setStatus('delayed');
      } catch (error) {
        setFeedback({ text: failureText(error), error: true });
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
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    </form>
  );
}
