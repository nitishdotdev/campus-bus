import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { checkStops, type StopDraft, type PositionedStop } from '../../lib/routeStops';
import { isValidPoint } from '../../lib/mapGeometry';
import { isReadTimeout, readSignal } from '../../lib/requestTimeout';
import { errText, Notice } from './adminShared';
import './routePin.css';
import { RoutePreview } from './RoutePreview';

interface NewStop extends StopDraft { key: number; selectedPlace?: string; pin?: number; address?: string }
interface KnownStop { name: string; route: string; lat: number; lng: number }
interface Capabilities { autocomplete: boolean; reverse: boolean; geocode: boolean; routing: boolean }
type Point = { lat: number; lng: number };
interface Match { label: string; lat: number; lng: number }
const blank = (key: number): NewStop => ({ key, name: '', lat: '', lng: '' });
type Search = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'results'; matches: Match[] };

function StopEntry({ stop, label, disabled, update, intermediate, pin, known, autocomplete, near }: {
  pin: () => void; known: KnownStop[]; autocomplete: boolean; near?: Point;
  stop: NewStop; label: string; disabled: boolean; update: (stop: NewStop) => void;
  intermediate?: { remove: () => void; up?: () => void; down?: () => void };
}) {
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [manual, setManual] = useState(false);
  const [search, setSearch] = useState<Search | null>(null);
  const pending = useRef<AbortController | null>(null);
  const delay = useRef<number | undefined>(undefined);
  const term = stop.name.trim().toLocaleLowerCase();
  const nearby = term.length >= 2 && !stop.lat && !stop.lng && !manual
    ? known.filter(s => s.name.toLocaleLowerCase().includes(term) && isValidPoint(s.lat, s.lng)).slice(0, 4) : [];
  useEffect(() => () => { pending.current?.abort(); window.clearTimeout(delay.current); }, []);
  const clearSearch = () => {
    window.clearTimeout(delay.current);
    pending.current?.abort(); pending.current = null; setSearch(null);
  };
  const find = async (query: string) => {
    window.clearTimeout(delay.current);
    if (disabled || pending.current || query.length < 2) return;
    const controller = new AbortController();
    pending.current = controller;
    setSearch({ kind: 'loading' });
    try {
      const data = await api<{ matches: Match[] }>('POST', '/api/admin/route-builder/geocode', { query, ...(autocomplete && near ? { near } : {}) }, readSignal(controller.signal));
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.matches)) { setSearch({ kind: 'error', text: 'The service returned an unusable place list.' }); return; }
      setSearch({ kind: 'results', matches: data.matches.filter((m) => m && typeof m.label === 'string' && m.label.trim() && isValidPoint(m.lat, m.lng)) });
    } catch (error) {
      if (!controller.signal.aborted) setSearch({ kind: 'error', text: isReadTimeout(error) ? 'The request timed out.' : errText(error) });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return <fieldset className="route-builder-stop" disabled={disabled}>
    <legend>{label}</legend>
    <div className="admin-toolbar">
      <div className="admin-field route-builder-query">
        <label htmlFor={id}>Stop name or place</label>
        <input id={id} ref={nameInput} maxLength={120} required value={stop.name} onChange={(e) => {
          clearSearch();
          const query = e.target.value.trim();
          if (autocomplete && query.length >= 3 && !manual && (stop.selectedPlace || (!stop.lat && !stop.lng))) {
            delay.current = window.setTimeout(() => void find(query), 650);
          }
          // Changing a chosen place invalidates its coordinates. Manually surveyed coordinates may be relabelled.
          update({ ...stop, name: e.target.value, ...(stop.selectedPlace ? { lat: '', lng: '', selectedPlace: undefined } : {}) });
        }} />
      </div>
      <button type="button" className="admin-btn" onClick={() => void find(stop.name.trim())} disabled={disabled || stop.name.trim().length < 2 || search?.kind === 'loading'}>
        {search?.kind === 'loading' ? 'Finding places…' : 'Find places'}
      </button>
    </div>
    {nearby.length > 0 && <div>
      <strong>Reuse a stop from this college</strong>
      <ul className="route-builder-matches">
        {nearby.map((place, i) => <li key={i}>
          <button type="button" className="admin-btn" onClick={() => {
            clearSearch();
            update({ ...stop, name: place.name, selectedPlace: place.name, lat: String(place.lat), lng: String(place.lng) });
          }}>{place.name} · {place.route}</button>
        </li>)}
      </ul>
    </div>}
    {search?.kind === 'error' && <Notice tone="error">Place search unavailable. {search.text} Enter verified coordinates or choose a point on the map.</Notice>}
    {search?.kind === 'results' && <>
      <p role="status">{search.matches.length ? 'Choose the correct place from the matches.' : 'No matching places. Refine the name or enter verified coordinates.'}</p>
      {search.matches.length > 0 && <ul className="route-builder-matches" aria-label={`${label} place matches`}>
        {search.matches.map((match, i) => <li key={i}><button className="admin-btn" type="button" onClick={() => {
          clearSearch(); setManual(false);
          update({ ...stop, lat: String(match.lat), lng: String(match.lng), selectedPlace: match.label, address: undefined });
          nameInput.current?.focus();
        }}>{match.label} <span>({match.lat}, {match.lng})</span></button></li>)}
      </ul>}
    </>}
    {stop.selectedPlace && <p role="status">Selected: {stop.selectedPlace} ({stop.lat}, {stop.lng}).</p>}
    {stop.address && <p role="status">{stop.address}</p>}
    <button type="button" className="admin-btn" onClick={() => { clearSearch(); pin(); }}>Choose on map</button>
    {!manual && !stop.address && !stop.selectedPlace && stop.lat && stop.lng && <p>Manually entered coordinates: {stop.lat}, {stop.lng}.</p>}
    <button className="admin-btn" type="button" aria-expanded={manual} aria-controls={`${id}-coords`} onClick={() => { clearSearch(); setManual(!manual); }}>
      {manual ? 'Hide coordinates' : 'Enter verified coordinates'}
    </button>
    <div id={`${id}-coords`} hidden={!manual}>
      <p className="admin-muted">Use coordinates you have checked for this stop.</p>
      <div className="admin-toolbar">
        {(['lat', 'lng'] as const).map((axis) => <label className="admin-field" key={axis}>{axis === 'lat' ? 'Latitude' : 'Longitude'}
          <input inputMode="decimal" maxLength={32} value={stop[axis]} onChange={(e) => {
            clearSearch(); update({ ...stop, [axis]: e.target.value, selectedPlace: undefined, address: undefined });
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

export function NewRouteBuilder({ knownStops, busy, creating, editorDirty, onDirtyChange, onCreate }: {
  knownStops: KnownStop[]; busy: boolean; creating: boolean; editorDirty: boolean; onDirtyChange: (dirty: boolean) => void;
  onCreate: (name: string, stops: PositionedStop[]) => Promise<boolean>;
}) {
  const next = useRef(2);
  const submitting = useRef(false);
  const [name, setName] = useState('');
  const [stops, setStops] = useState<NewStop[]>(() => [blank(0), blank(1)]);
  const [error, setError] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const lookups = useRef(new Map<number, AbortController>());
  const revision = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const requests = lookups.current;
    void api<Capabilities>('GET', '/api/admin/route-builder/capabilities', undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setCapabilities(data); })
      .catch(() => { /* Explicit lookup and manual pins still work with an older API. */ });
    return () => { controller.abort(); requests.forEach(r => r.abort()); };
  }, []);
  useEffect(() => {
    if (target !== null) {
      preview.current?.focus({ preventScroll: true });
      preview.current?.scrollIntoView({ block: 'start' });
    }
  }, [target]);
  const index = stops.findIndex(s => s.key === target);
  const firstKnown = knownStops.find(s => isValidPoint(s.lat, s.lng));
  const near = firstKnown ? { lat: firstKnown.lat, lng: firstKnown.lng } : undefined;
  const place = (position: number, point: Point) => {
    const stop = stops[position];
    if (busy || !stop || !isValidPoint(point.lat, point.lng)) return;
    setError('');
    setTarget(null);
    const pin = ++revision.current;
    const key = stop.key;
    lookups.current.get(key)?.abort();
    const pending = capabilities?.reverse;
    const lat = point.lat.toFixed(6), lng = point.lng.toFixed(6);
    setStops(old => old.map(s => s.key === key ? {
      ...s, lat, lng, pin, selectedPlace: undefined,
      address: pending ? 'Looking up the nearest address…' : 'Map pin placed. Check the stop name before saving.'
    } : s));
    if (!pending) return;
    const controller = new AbortController();
    lookups.current.set(key, controller);
    const finish = (address: string, suggestion?: string) => {
      if (controller.signal.aborted) return;
      lookups.current.delete(key);
      setStops(old => old.map(s => s.key === key && s.pin === pin && s.lat === lat && s.lng === lng && !s.selectedPlace && s.address
        ? { ...s, address, name: s.name.trim() ? s.name : (suggestion ?? '').slice(0, 120) } : s));
    };
    void api<{ matches: Match[] }>('POST', '/api/admin/route-builder/reverse',
      { lat: Number(lat), lng: Number(lng) }, readSignal(controller.signal))
      .then(data => {
        const label = data.matches?.[0]?.label?.trim();
        if (label) finish('Near ' + label + ' · Edit the stop name above if needed.', label.split(',')[0]);
        else finish('No nearby address found. Check the stop name and pin.');
      })
      .catch(() => finish('Address lookup unavailable. Your pin is kept. Check the stop name.'));
  };
  const dirty = name !== '' || stops.length !== 2 || stops.some((s) => s.name || s.lat || s.lng);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const update = (stop: NewStop) => {
    setTarget(null);
    setError('');
    setStops((before) => before.map((s) => s.key === stop.key ? stop : s));
  };
  const moveIntermediate = (key: number, delta: -1 | 1) => {
    setTarget(null);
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
        setTarget(null); setName(''); setStops([blank(next.current++), blank(next.current++)]);
      }
    } finally { submitting.current = false; }
  }}>
    <div className="admin-field">
      <label htmlFor="route-name">Route name</label>
      <input id="route-name" required maxLength={120} value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setError(''); }} />
    </div>
    <p className="admin-muted">Your route code is assigned when you save. Choose a place or enter verified coordinates for each stop.</p>
    {capabilities && !capabilities.geocode && !capabilities.autocomplete && <p className="admin-muted">External place search is not configured. Reuse a matching college stop or place a pin on the map.</p>}
    {capabilities?.autocomplete && <p className="admin-muted">After three characters, place search sends the name and a local reference point to the configured search provider.</p>}
    {stops.map((stop, i) => <StopEntry key={`${stop.key}:${stop.pin ?? 0}`} stop={stop}
      pin={() => { setTarget(stop.key); preview.current?.scrollIntoView({ block: 'start' }); }} known={knownStops}
      near={near} autocomplete={capabilities?.autocomplete === true}
      label={i === 0 ? 'Starting point' : i === stops.length - 1 ? 'Ending point' : `Intermediate stop ${i}`} disabled={busy} update={update}
      intermediate={i === 0 || i === stops.length - 1 ? undefined : {
        up: i > 1 ? () => moveIntermediate(stop.key, -1) : undefined,
        down: i < stops.length - 2 ? () => moveIntermediate(stop.key, 1) : undefined,
        remove: () => { setTarget(null); setError(''); setStops((old) => old.filter((s) => s.key !== stop.key)); }
      }} />)}
    <div><button className="admin-btn" type="button" disabled={busy || stops.length >= 200} onClick={() => {
      const added = blank(next.current++); setError('');
      setStops((old) => [...old.slice(0, -1), added, old[old.length - 1]!]);
    }}>Add intermediate stop</button></div>
    <div ref={preview} tabIndex={-1} className="route-pin-panel">
      <strong>{stops.filter(s => s.lat && s.lng && isValidPoint(Number(s.lat), Number(s.lng))).length} of {stops.length} pins placed</strong>
      {index >= 0 ? <>
        {capabilities?.reverse && <p className="admin-muted">Placing a pin sends its location to the address provider.</p>}
        <p role="status">Zoom in, then click or tap the map to place stop {index + 1}. You can also enter verified coordinates.</p>
        <button className="admin-btn" type="button" onClick={() => setTarget(null)}>Cancel map selection</button>
      </> : <p className="admin-muted">Choose a place or use “Choose on map”. Drag a numbered pin to adjust its location.</p>}
      {capabilities && !capabilities.routing && <p className="admin-muted">Road routing is not configured. You can save verified stop locations.</p>}
      <RoutePreview drafts={stops} label="New route preview" disabled={busy}
        pinEditor={{ target: index, count: stops.length, place, initial: near }} />
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {editorDirty && <p className="admin-muted">Save your changes in the open route editor before creating a different route.</p>}
    <div><button className="admin-btn admin-btn-primary" type="submit" disabled={busy || editorDirty}>{creating ? 'Creating…' : 'Create route'}</button></div>
  </form>;
}
