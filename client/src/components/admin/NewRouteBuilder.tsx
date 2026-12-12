import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { checkStops, type StopDraft, type PositionedStop } from '../../lib/routeStops';
import { isValidPoint } from '../../lib/mapGeometry';
import { isReadTimeout, readSignal } from '../../lib/requestTimeout';
import { errText, Notice } from './adminShared';
import { RoutePreview } from './RoutePreview';

interface NewStop extends StopDraft { key: number; selectedPlace?: string }
interface Match { label: string; lat: number; lng: number }
const blank = (key: number): NewStop => ({ key, name: '', lat: '', lng: '' });
type Search = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'results'; matches: Match[] };

function StopEntry({ stop, label, disabled, autoLookup, update, intermediate }: {
  stop: NewStop; label: string; disabled: boolean; autoLookup: boolean; update: (stop: NewStop) => void;
  intermediate?: { remove: () => void; up?: () => void; down?: () => void };
}) {
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [manual, setManual] = useState(false);
  const [search, setSearch] = useState<Search | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const clearSearch = () => { pending.current?.abort(); pending.current = null; setSearch(null); };
  const find = async () => {
    if (disabled || pending.current || stop.name.trim().length < 2) return;
    const controller = new AbortController();
    pending.current = controller;
    setSearch({ kind: 'loading' });
    try {
      const data = await api<{ matches: Match[] }>('POST', '/api/admin/route-builder/geocode', { query: stop.name.trim() }, readSignal(controller.signal));
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.matches)) { setSearch({ kind: 'error', text: 'The service returned an unusable place list.' }); return; }
      setSearch({ kind: 'results', matches: data.matches.filter((m) => m && typeof m.label === 'string' && m.label.trim() && isValidPoint(m.lat, m.lng)) });
    } catch (error) {
      if (!controller.signal.aborted) setSearch({ kind: 'error', text: isReadTimeout(error) ? 'The request timed out.' : errText(error) });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return <fieldset className="route-builder-stop" disabled={disabled} onBlur={(event) => {
    // Search a finished entry only after opt-in; never send a keystroke or overwrite coordinates.
    if (!autoLookup || manual || search !== null || stop.lat || stop.lng ||
        !event.relatedTarget || event.currentTarget.contains(event.relatedTarget) ||
        event.relatedTarget.closest('[data-auto-place-lookup]')) return;
    void find();
  }}>
    <legend>{label}</legend>
    <div className="admin-toolbar">
      <div className="admin-field route-builder-query">
        <label htmlFor={id}>Stop name or place</label>
        <input id={id} ref={nameInput} maxLength={120} required value={stop.name} onChange={(e) => {
          clearSearch();
          // Changing a chosen place invalidates its coordinates. Manually surveyed coordinates may be relabelled.
          update({ ...stop, name: e.target.value, ...(stop.selectedPlace ? { lat: '', lng: '', selectedPlace: undefined } : {}) });
        }} />
      </div>
      <button type="button" className="admin-btn" onClick={() => void find()} disabled={disabled || stop.name.trim().length < 2 || search?.kind === 'loading'}>
        {search?.kind === 'loading' ? 'Finding places…' : 'Find places'}
      </button>
    </div>
    {search?.kind === 'error' && <Notice tone="error">Place search unavailable. {search.text} Enter verified coordinates instead.</Notice>}
    {search?.kind === 'results' && <>
      <p role="status">{search.matches.length ? 'Choose the correct place from the matches.' : 'No matching places. Refine the name or enter verified coordinates.'}</p>
      {search.matches.length > 0 && <ul className="route-builder-matches" aria-label={`${label} place matches`}>
        {search.matches.map((match, i) => <li key={i}><button className="admin-btn" type="button" onClick={() => {
          clearSearch(); setManual(false);
          update({ ...stop, lat: String(match.lat), lng: String(match.lng), selectedPlace: match.label });
          nameInput.current?.focus();
        }}>{match.label} <span>({match.lat}, {match.lng})</span></button></li>)}
      </ul>}
    </>}
    {stop.selectedPlace && <p role="status">Selected: {stop.selectedPlace} ({stop.lat}, {stop.lng}).</p>}
    {!manual && !stop.selectedPlace && stop.lat && stop.lng && <p>Manually entered coordinates: {stop.lat}, {stop.lng}.</p>}
    <button className="admin-btn" type="button" aria-expanded={manual} aria-controls={`${id}-coords`} onClick={() => setManual(!manual)}>
      {manual ? 'Hide coordinates' : 'Enter verified coordinates'}
    </button>
    <div id={`${id}-coords`} hidden={!manual}>
      <p className="admin-muted">Use coordinates you have checked for this stop.</p>
      <div className="admin-toolbar">
        {(['lat', 'lng'] as const).map((axis) => <label className="admin-field" key={axis}>{axis === 'lat' ? 'Latitude' : 'Longitude'}
          <input inputMode="decimal" maxLength={32} value={stop[axis]} onChange={(e) => {
            clearSearch(); update({ ...stop, [axis]: e.target.value, selectedPlace: undefined });
          }} />
        </label>)}
      </div>
    </div>
    {intermediate && <div className="admin-row-actions">
      <button className="admin-btn" type="button" disabled={!intermediate.up} onClick={intermediate.up} aria-label={`Move ${label.toLowerCase()} up`}>Move up</button>
      <button className="admin-btn" type="button" disabled={!intermediate.down} onClick={intermediate.down} aria-label={`Move ${label.toLowerCase()} down`}>Move down</button>
      <button className="admin-btn" type="button" onClick={intermediate.remove} aria-label={`Remove ${label.toLowerCase()}`}>Remove stop</button>
    </div>}
  </fieldset>;
}

export function NewRouteBuilder({ busy, creating, editorDirty, onDirtyChange, onCreate }: {
  busy: boolean; creating: boolean; editorDirty: boolean; onDirtyChange: (dirty: boolean) => void;
  onCreate: (name: string, stops: PositionedStop[]) => Promise<boolean>;
}) {
  const autoLookupDescription = useId();
  const next = useRef(2);
  const submitting = useRef(false);
  const [name, setName] = useState('');
  const [autoLookup, setAutoLookup] = useState(false);
  const [stops, setStops] = useState<NewStop[]>(() => [blank(0), blank(1)]);
  const [error, setError] = useState('');
  const dirty = name !== '' || stops.length !== 2 || stops.some((s) => s.name || s.lat || s.lng);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const update = (stop: NewStop) => {
    setError('');
    setStops((before) => before.map((s) => s.key === stop.key ? stop : s));
  };
  const moveIntermediate = (key: number, delta: -1 | 1) => {
    setError('');
    setStops((old) => {
      const from = old.findIndex((s) => s.key === key);
      const to = from + delta;
      if (from < 1 || from >= old.length - 1 || to < 1 || to >= old.length - 1) return old;
      const reordered = [...old];
      [reordered[from], reordered[to]] = [old[to]!, old[from]!];
      return reordered;
    });
  };
  return <form id="new-route" className="route-builder-form" aria-label="Create route" onSubmit={async (e) => {
    e.preventDefault();
    if (busy || editorDirty || submitting.current) return;
    if (!name.trim()) { setError('Enter a route name.'); return; }
    const checked = checkStops(stops, true);
    if (!checked.ok) { setError(checked.message + ' Select a place or enter verified coordinates.'); return; }
    submitting.current = true; setError('');
    try {
      if (await onCreate(name.trim(), checked.stops)) {
        setName(''); setStops([blank(next.current++), blank(next.current++)]);
      }
    } finally { submitting.current = false; }
  }}>
    <div className="admin-field">
      <label htmlFor="route-name">Route name</label>
      <input id="route-name" required maxLength={120} value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setError(''); }} />
    </div>
    <p className="admin-muted">Your route code is assigned when you save. Choose a place or enter verified coordinates for each stop.</p>
    <label className="admin-btn route-builder-auto">
      <input type="checkbox" data-auto-place-lookup aria-describedby={autoLookupDescription} checked={autoLookup} disabled={busy} onChange={(e) => setAutoLookup(e.target.checked)} />
      Search places automatically
    </label>
    <p className="admin-muted" id={autoLookupDescription}>When enabled, leaving a stop entry sends that name to the map provider. Choose a match to place its pin.</p>
    {stops.map((stop, i) => <StopEntry key={stop.key} stop={stop}
      label={i === 0 ? 'Starting point' : i === stops.length - 1 ? 'Ending point' : `Intermediate stop ${i}`} disabled={busy} autoLookup={autoLookup} update={update}
      intermediate={i === 0 || i === stops.length - 1 ? undefined : {
        up: i > 1 ? () => moveIntermediate(stop.key, -1) : undefined,
        down: i < stops.length - 2 ? () => moveIntermediate(stop.key, 1) : undefined,
        remove: () => { setError(''); setStops((old) => old.filter((s) => s.key !== stop.key)); }
      }} />)}
    <div><button className="admin-btn" type="button" disabled={busy || stops.length >= 200} onClick={() => {
      const added = blank(next.current++); setError('');
      setStops((old) => [...old.slice(0, -1), added, old[old.length - 1]!]);
    }}>Add intermediate stop</button></div>
    <RoutePreview drafts={stops} label="New route preview" disabled={busy} />
    {error && <Notice tone="error">{error}</Notice>}
    {editorDirty && <p className="admin-muted">Save your changes in the open route editor before creating a different route.</p>}
    <div><button className="admin-btn admin-btn-primary" type="submit" disabled={busy || editorDirty}>{creating ? 'Creating…' : 'Create route'}</button></div>
  </form>;
}
