import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import type { CollegeItem } from '../../lib/platform';
import type { useGuard } from '../../lib/platformGuard';
import { usePlatformAuth } from '../../lib/platformAuth';
import { Modal } from '../../components/platform/Modal';

type Guard = ReturnType<typeof useGuard>;
type Option = { id: number; label: string };
type Options = { drivers: Option[]; buses: Option[]; routes: Option[] };
export type PlatformRoute = {
  id: number;
  name: string;
  status: 'active' | 'disabled';
  stops: { id: number; name: string; lat: number; lng: number }[];
  schedules: { id: number; departureTime: string; arrivalTime: string | null; direction: string | null; days: number[] }[];
};

function CollegeSelect({ colleges, value, onChange }: { colleges: CollegeItem[]; value: string; onChange: (value: string) => void }) {
  return <label className="field">College<select name="college" required value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">Choose an active college</option>
    {colleges.map((college) => <option key={college.id} value={college.id}>{college.name}</option>)}
  </select></label>;
}

export function NewTransportRecord({ kind, colleges, guard, onClose, onSaved }: {
  kind: 'routes' | 'assignments'; colleges: CollegeItem[]; guard: Guard; onClose: () => void; onSaved: () => void;
}) {
  const { reportError } = usePlatformAuth();
  const [college, setCollege] = useState('');
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!college || kind !== 'assignments') return;
    let active = true;
    void api<Options>('GET', `/api/super-admin/assignments/options/${college}`)
      .then((data) => { if (active) setOptions(data); })
      .catch((err: unknown) => {
        if (active && !reportError(err)) setError(err instanceof ApiError ? err.message : 'Assignment options could not be loaded.');
      });
    return () => { active = false; };
  }, [college, kind, reportError]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const body = kind === 'routes'
      ? { collegeId: Number(college), code: form.get('code'), name: form.get('name') }
      : { collegeId: Number(college), driverId: Number(form.get('drivers')), busId: Number(form.get('buses')), routeId: Number(form.get('routes')) };
    try {
      await guard(async () => { await api('POST', `/api/super-admin/${kind}`, body); onSaved(); }, setError);
    } finally {
      setBusy(false);
    }
  }

  const label = kind === 'routes' ? 'Create route' : 'Create assignment';
  return <Modal title={label} onClose={onClose}>
    <form className="sa-lifecycle" onSubmit={(e) => void submit(e)}>
      <CollegeSelect colleges={colleges} value={college} onChange={(value) => { setOptions(null); setError(''); setCollege(value); }} />
      {kind === 'routes' && <>
        <label className="field">Route code<input name="code" required maxLength={30} /></label>
        <label className="field">Route name<input name="name" required maxLength={120} /></label>
      </>}
      {kind === 'assignments' && college && !options && !error && <p role="status">Loading assignment options…</p>}
      {kind === 'assignments' && options && ([['drivers', 'Driver'], ['buses', 'Bus'], ['routes', 'Route']] as const)
        .map(([key, name]) => <label className="field" key={key}>{name}<select name={key} required>
          <option value="">{options[key].length ? `Choose ${name.toLowerCase()}` : `No active ${key}`}</option>
          {options[key].map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select></label>)}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || !college || (kind === 'assignments' && !options)}>{busy ? 'Saving…' : label}</button>
    </form>
  </Modal>;
}

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const stopFields = [['name', 'Stop name'], ['lat', 'Latitude'], ['lng', 'Longitude']] as const;
const scheduleFields = [['departureTime', 'Departure'], ['arrivalTime', 'Arrival'], ['direction', 'Direction']] as const;
type Editor = 'route' | 'stops' | 'schedules';

export function EditPlatformRoute({ route, edit, guard, onClose, onSaved }: {
  route: PlatformRoute; edit: Editor; guard: Guard; onClose: () => void; onSaved: (value: PlatformRoute) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stops, setStops] = useState(() => route.stops.map((s) => ({
    ...s, lat: String(s.lat), lng: String(s.lng)
  })));
  const [schedules, setSchedules] = useState(route.schedules);
  const [nextId, setNextId] = useState(-1);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    let body: unknown;
    if (edit === 'route') body = { name: form.get('name'), status: form.get('status') };
    if (edit === 'stops') body = { stops: stops.map((s, position) => ({ position, name: s.name, lat: Number(s.lat), lng: Number(s.lng) })) };
    if (edit === 'schedules') body = { schedules: schedules.map(({ departureTime, arrivalTime, direction, days }) => ({
      departureTime, arrivalTime: arrivalTime || null, direction: direction?.trim() || null, days
    })) };
    const base = `/api/super-admin/routes/${route.id}`;
    try {
      await guard(async () => {
        const result = await api<{ route: PlatformRoute }>(edit === 'route' ? 'PATCH' : 'PUT', edit === 'route' ? base : `${base}/${edit}`, body);
        onSaved(result.route);
      }, setError);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={edit === 'route' ? 'Edit route' : edit === 'stops' ? 'Edit stops' : 'Edit schedule'} onClose={onClose}>
    <form className="sa-lifecycle" onSubmit={(e) => void submit(e)}>
      {edit === 'route' && <>
        <label className="field">Name<input name="name" defaultValue={route.name} required maxLength={120} /></label>
        <label className="field">Status<select name="status" defaultValue={route.status}>
          <option value="active">Active</option><option value="disabled">Inactive</option>
        </select></label>
      </>}
      {edit === 'stops' && <>
        {stops.map((stop, index) => <fieldset className="field" key={stop.id}>
          <legend>Stop {index + 1}</legend>
          {stopFields.map(([key, label]) => <label className="field" key={key}>{label}<input type={key === 'name' ? 'text' : 'number'}
            maxLength={key === 'name' ? 120 : undefined} step={key === 'name' ? undefined : 'any'} required value={stop[key]}
            onChange={(e) => setStops((items) => items.map((item) => item.id === stop.id ? { ...item, [key]: e.target.value } : item))} /></label>)}
          <div className="sa-actions">
            <button type="button" className="btn" disabled={index === 0} onClick={() => setStops((items) => {
              const reordered = [...items];
              [reordered[index - 1], reordered[index]] = [reordered[index]!, reordered[index - 1]!];
              return reordered;
            })}>Move stop {index + 1} up</button>
            <button type="button" className="btn" onClick={() => setStops((items) => items.filter((item) => item.id !== stop.id))}>Remove stop {index + 1}</button>
          </div>
        </fieldset>)}
        <button type="button" className="btn" disabled={stops.length >= 200} onClick={() => {
          setStops([...stops, { id: nextId, name: '', lat: '', lng: '' }]); setNextId(nextId - 1);
        }}>Add stop</button>
      </>}
      {edit === 'schedules' && <>
        {schedules.map((schedule, index) => <fieldset className="field" key={schedule.id}>
          <legend>Departure {index + 1} (Asia/Kolkata)</legend>
          {scheduleFields.map(([key, label]) => <label className="field" key={key}>{label}<input type={key === 'direction' ? 'text' : 'time'}
            required={key === 'departureTime'} maxLength={key === 'direction' ? 60 : undefined} value={schedule[key] ?? ''}
            onChange={(e) => setSchedules((items) => items.map((item) => item.id === schedule.id ? { ...item, [key]: e.target.value } : item))} /></label>)}
          <fieldset className="field"><legend>Service days</legend>
            {weekdays.map((day, i) => <label key={day}><input type="checkbox" checked={schedule.days.includes(i + 1)} onChange={(e) =>
              setSchedules((items) => items.map((item) => item.id === schedule.id
                ? { ...item, days: e.target.checked ? [...item.days, i + 1] : item.days.filter((d) => d !== i + 1) } : item))
            } /> {day}</label>)}
          </fieldset>
          <button type="button" className="btn" onClick={() => setSchedules((items) => items.filter((item) => item.id !== schedule.id))}>Remove departure {index + 1}</button>
        </fieldset>)}
        <button type="button" className="btn" disabled={schedules.length >= 50} onClick={() => {
          setSchedules([...schedules, { id: nextId, departureTime: '', arrivalTime: null, direction: null, days: [1, 2, 3, 4, 5] }]);
          setNextId(nextId - 1);
        }}>Add departure</button>
      </>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || (edit === 'stops' && stops.length < 2) || (edit === 'schedules' && schedules.some((schedule) => !schedule.days.length))}>{busy ? 'Saving…' : 'Save changes'}</button>
    </form>
  </Modal>;
}
