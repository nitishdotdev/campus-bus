import { useEffect, useId, useRef, useState } from 'react';
import { StopSurvey } from './StopSurvey';
import { useIsDemo } from '../../lib/rolePath';
import { checkStops, type StopDraft, type PositionedStop } from '../../lib/routeStops';
import { api } from '../../lib/api';
import { isValidPoint } from '../../lib/mapGeometry';
import { readSignal } from '../../lib/requestTimeout';
import { Notice } from './adminShared';
import { FindPlaces, PlaceMatches, usePlaceLookup, type PlaceMatch } from './StopPlaceLookup';
import './routePin.css';
import { RoutePreview } from './RoutePreview';

interface NewStop extends StopDraft { key: number; selectedPlace?: string; pin?: number; address?: string }
interface KnownStop { name: string; route: string; lat: number; lng: number }
interface Capabilities { geoapify?: boolean; autocomplete: boolean; reverse: boolean; geocode: boolean; routing: boolean }
type Point = { lat: number; lng: number };
const blank = (key: number): NewStop => ({ key, name: '', lat: '', lng: '' });

function StopEntry({ row, stop, label, disabled, autoLookup, update, intermediate, pin, known, near }: {
  row?: number; pin: () => void; known: KnownStop[]; near?: Point;
  stop: NewStop; label: string; disabled: boolean; autoLookup: boolean; update: (stop: NewStop, focus?: boolean) => void;
  intermediate?: { remove: () => void; up?: () => void; down?: () => void };
}) {
  const generated = useId();
  const id = row === undefined ? generated : 'stop-name-' + row;
  const demo = useIsDemo();
  const nameInput = useRef<HTMLInputElement>(null);
  const [manual, setManual] = useState(row !== undefined);
  const lookup = usePlaceLookup(stop.name, disabled, autoLookup ? near : undefined);
  const { search, find, clearSearch } = lookup;
  const term = stop.name.trim().toLocaleLowerCase();
  const nearby = term.length >= 2 && !stop.lat && !stop.lng
    ? known.filter(s => s.name.toLocaleLowerCase().includes(term) && isValidPoint(s.lat, s.lng)).slice(0, 4) : [];
  return <fieldset data-stop-key={stop.key} className="route-builder-stop" disabled={disabled} onBlur={(event) => {
    // Search a finished entry only after opt-in; never send a keystroke or overwrite coordinates.
    if (!autoLookup || (manual && row === undefined) || search !== null || stop.lat || stop.lng ||
        !event.relatedTarget || event.currentTarget.contains(event.relatedTarget) ||
        event.relatedTarget.closest('[data-auto-place-lookup]')) return;
    void find();
  }}>
    <legend>{label}</legend>
    <div className="admin-toolbar">
      <div className="admin-field route-builder-query">
        <label htmlFor={id}>{row === undefined ? 'Stop name or place' : label + ' name'}</label>
        <input id={id} ref={nameInput} maxLength={120} required value={stop.name}
          placeholder="Address, landmark or stop"
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void find();
          }} onChange={(e) => {
          clearSearch();
          // Changing a chosen place invalidates its coordinates. Manually surveyed coordinates may be relabelled.
          update({ ...stop, name: e.target.value, ...(stop.selectedPlace ? { lat: '', lng: '', selectedPlace: undefined } : {}) });
        }} />
      </div>
      <FindPlaces query={stop.name} disabled={disabled} lookup={lookup} />
    </div>
    {nearby.length > 0 && <div>
      <strong>Reuse a stop from this college</strong>
      <ul className="route-builder-matches">
        {nearby.map((place, i) => <li key={i}>
          <button type="button" className="admin-btn" onClick={() => {
            clearSearch();
            update({ ...stop, name: place.name, selectedPlace: place.name, lat: String(place.lat), lng: String(place.lng), address: undefined }, true);
          }}>{place.name} · {place.route}</button>
        </li>)}
      </ul>
    </div>}
    <PlaceMatches search={search} label={label} disabled={disabled} onSelect={(match) => {
      clearSearch(); setManual(false);
      update({ ...stop, lat: String(match.lat), lng: String(match.lng), selectedPlace: match.label, address: undefined }, true);
      nameInput.current?.focus();
    }} />
    {stop.selectedPlace && <p role="status">Selected: {stop.selectedPlace} ({stop.lat}, {stop.lng}).</p>}
    {stop.address && <p role="status">{stop.address}</p>}
    {import.meta.env.VITE_FIELD_SURVEY !== 'false' && !demo && !disabled && (
      <StopSurvey key={JSON.stringify([stop.key, stop.lat, stop.lng])} confirm={(lat, lng) => {
        clearSearch();
        setManual(true);
        update({ ...stop, lat, lng, selectedPlace: undefined, address: undefined }, true);
      }} />
    )}
    {!manual && !stop.selectedPlace && stop.lat && stop.lng && <p>Coordinates: {stop.lat}, {stop.lng}.</p>}
    <div className="admin-row-actions">
      <button type="button" className="admin-btn" onClick={() => { clearSearch(); pin(); }}>Choose on map</button>

      <button className="admin-btn" type="button" aria-expanded={manual} aria-controls={`${id}-coords`} onClick={() => { clearSearch(); setManual(!manual); }}>
        {manual ? 'Hide coordinates' : 'Enter verified coordinates'}
      </button>
    </div>
    <div id={`${id}-coords`} hidden={!manual}>
      <p className="admin-muted">Use coordinates you have checked for this stop.</p>
      <div className="admin-toolbar">
        {(['lat', 'lng'] as const).map((axis) => <label className="admin-field" key={axis}>{axis === 'lat' ? 'Latitude' : 'Longitude'}
          <input id={row === undefined ? undefined : 'stop-' + axis + '-' + row} inputMode="decimal" maxLength={32} value={stop[axis]} onChange={(e) => {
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

export function NewRouteBuilder({ existing, knownStops, busy, creating, editorDirty, onDirtyChange, onCreate }: {
  existing?: PositionedStop[]; knownStops: KnownStop[]; busy: boolean; creating: boolean; editorDirty: boolean; onDirtyChange: (dirty: boolean) => void;
  onCreate: (name: string, stops: PositionedStop[]) => Promise<boolean>;
}) {
  const autoLookupDescription = useId();
  const next = useRef(existing?.length ?? 2);
  const [selected, select] = useState<number | null>(null);
  const [focus, setFocus] = useState<Point>();
  const [undo, setUndo] = useState<NewStop>();
  const original = existing?.map(({ id, name, lat, lng }, key) => ({ id, key, name, lat: String(lat), lng: String(lng) }));
  const submitting = useRef(false);
  const [name, setName] = useState('');
  const [autoLookup, setAutoLookup] = useState(false);
  const [stops, setStops] = useState<NewStop[]>(() => original ?? [blank(0), blank(1)]);
  const [error, setError] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const entries = useRef<HTMLDivElement>(null);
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
  const selectedIndex = stops.findIndex(s => s.key === selected);
  const firstKnown = knownStops.find(s => isValidPoint(s.lat, s.lng));
  const near = firstKnown ? { lat: firstKnown.lat, lng: firstKnown.lng } : undefined;
  const place = (position: number, point: Point) => {
    const stop = stops[position];
    if (busy || !stop || !isValidPoint(point.lat, point.lng)) return;
    setError('');
    setTarget(null);
    select(stop.key);
    setUndo(stop);
    setFocus(undefined);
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
    void api<{ matches: PlaceMatch[] }>('POST', '/api/admin/route-builder/reverse',
      { lat: Number(lat), lng: Number(lng) }, readSignal(controller.signal))
      .then(data => {
        const label = data.matches?.[0]?.label?.trim();
        if (label) finish('Near ' + label + ' · Edit the stop name above if needed.', label.split(',')[0]);
        else finish('No nearby address found. Check the stop name and pin.');
      })
      .catch(() => finish('Address lookup unavailable. Your pin is kept. Check the stop name.'));
  };
  const dirty = original ? stops.length !== original.length || stops.some((s, i) => {
    const saved = original[i];
    return !saved || saved.id !== s.id || saved.name !== s.name || saved.lat !== s.lat || saved.lng !== s.lng;
  }) : name !== '' || stops.length !== 2 || stops.some((s) => s.name || s.lat || s.lng);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const update = (stop: NewStop, zoom = false) => {
    if (zoom) {
      setUndo(stops.find(s => s.key === stop.key));
      select(stop.key);
      setFocus({ lat: Number(stop.lat), lng: Number(stop.lng) });
      if (window.matchMedia('(max-width: 1149px)').matches) {
        requestAnimationFrame(() => preview.current?.scrollIntoView({ block: 'start' }));
      }
    } else if (undo?.key === stop.key) setUndo(undefined);
    setTarget(null);
    setError('');
    setStops((before) => before.map((s) => s.key === stop.key ? stop : s));
  };
  const moveStop = (key: number, delta: -1 | 1) => {
    setTarget(null);
    setError('');
    setStops((old) => {
      const from = old.findIndex((s) => s.key === key);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= old.length) return old;
      const reordered = [...old];
      [reordered[from], reordered[to]] = [old[to]!, old[from]!];
      return reordered;
    });
  };
  return <form id={existing ? 'edit-stops' : 'new-route'} className="route-builder-form" aria-label={existing ? 'Edit stops' : 'Create route'} onSubmit={async (e) => {
    e.preventDefault();
    if (busy || editorDirty || submitting.current) return;
    if (!existing && !name.trim()) { setError('Enter a route name.'); return; }
    const checked = checkStops(stops, !existing);
    if (!checked.ok) { setError(checked.message + ' Select a place or enter verified coordinates.'); return; }
    submitting.current = true; setError('');
    try {
      if (await onCreate(name.trim(), checked.stops) && !existing) {
        setUndo(undefined); select(null); setFocus(undefined);
        setTarget(null); setName(''); setStops([blank(next.current++), blank(next.current++)]);
      }
    } finally { submitting.current = false; }
  }}>
    {!existing && <div className="admin-field">
      <label htmlFor="route-name">Route name</label>
      <input id="route-name" required maxLength={120} value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setError(''); }} />
    </div>}
    {capabilities && !capabilities.geocode && !capabilities.autocomplete && <p className="admin-muted">Search covers saved college stops. Place a pin for a new location.</p>}
    {capabilities?.geoapify && <p className="admin-muted">
      Address search and driving routes powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a>
      {' · '}<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>.
      Searches and placed pins are sent to the provider.
    </p>}
    <label className="admin-btn route-builder-auto">
      <input type="checkbox" data-auto-place-lookup aria-describedby={autoLookupDescription} checked={autoLookup} disabled={busy} onChange={(e) => setAutoLookup(e.target.checked)} />
      Search places automatically
    </label>
    <p className="admin-muted" id={autoLookupDescription}>Search on leaving a stop field. Configured providers receive the stop name.{capabilities?.autocomplete && near && ' Searches may include a college stop location to prioritize nearby results.'}</p>
    <div className="route-entries" ref={entries}>
      {stops.map((stop, i) => <StopEntry row={existing ? i : undefined} key={`${stop.key}:${i}:${stop.pin ?? 0}`} stop={stop}
        pin={() => {
          select(stop.key);
          if (stop.lat && stop.lng && isValidPoint(Number(stop.lat), Number(stop.lng))) setFocus({ lat: Number(stop.lat), lng: Number(stop.lng) });
          setTarget(stop.key);
        }} known={knownStops} near={capabilities?.autocomplete ? near : undefined}
        label={existing ? 'Stop ' + (i + 1) : i === 0 ? 'Starting point' : i === stops.length - 1 ? 'Ending point' : `Intermediate stop ${i}`} disabled={busy} autoLookup={autoLookup} update={update}
        intermediate={!existing && (i === 0 || i === stops.length - 1) ? undefined : {
          up: i > (existing ? 0 : 1) ? () => moveStop(stop.key, -1) : undefined,
          down: i < stops.length - (existing ? 1 : 2) ? () => moveStop(stop.key, 1) : undefined,
          remove: () => { setUndo(undefined); setTarget(null); setError(''); setStops((old) => old.filter((s) => s.key !== stop.key)); }
        }} />)}
    </div>
    <div><button className="admin-btn" type="button" disabled={busy || stops.length >= 200} onClick={() => {
      const added = blank(next.current++); setError('');
      setStops((old) => existing ? [...old, added] : [...old.slice(0, -1), added, old[old.length - 1]!]);
    }}>{existing ? 'Add stop' : 'Add intermediate stop'}</button></div>
    <div ref={preview} tabIndex={-1} className="route-pin-panel">
      <strong>{stops.filter(s => s.lat && s.lng && isValidPoint(Number(s.lat), Number(s.lng))).length} of {stops.length} pins placed</strong>
      {selectedIndex >= 0 && <p role="status">
        Selected stop {selectedIndex + 1} · {stops[selectedIndex]?.name || 'Unnamed stop'}
      </p>}
      {selectedIndex >= 0 && <button type="button" className="admin-btn" disabled={busy} onClick={() => {
        setTarget(null);
        const entry = entries.current?.querySelector<HTMLElement>(`[data-stop-key="${selected}"]`);
        entry?.scrollIntoView({ block: 'center' });
        entry?.querySelector('input')?.focus({ preventScroll: true });
      }}>Edit stop {selectedIndex + 1}</button>}
      {undo && <button className="admin-btn" type="button" disabled={busy} onClick={() => {
        lookups.current.get(undo.key)?.abort();
        update({ ...undo, address: undefined, pin: ++revision.current });
        select(undo.key);
        if (undo.lat && undo.lng) setFocus({ lat: Number(undo.lat), lng: Number(undo.lng) });
      }}>Undo placement</button>}
      {capabilities?.reverse && <p className="admin-muted">Adding or moving a pin sends its location to the address provider.</p>}
      {index >= 0 ? <>
        <p role="status">Zoom in, then click or tap the map to place stop {index + 1}. You can also enter verified coordinates.</p>
        <button className="admin-btn" type="button" onClick={() => setTarget(null)}>Cancel map selection</button>
      </> : <p className="admin-muted">Choose a place or use “Choose on map”. Drag a numbered pin to adjust its location.</p>}

      <RoutePreview drafts={stops} label={existing ? 'Route preview' : 'New route preview'} disabled={busy}
        pinEditor={{
          target: index, focus, selected: selectedIndex, count: stops.length, place, initial: near,
          select: i => { select(stops[i]?.key ?? null); setTarget(null); }
        }} />
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {editorDirty && <p className="admin-muted">Save your changes in the open route editor before creating a different route.</p>}
    <div><button className="admin-btn admin-btn-primary" type="submit" disabled={busy || editorDirty}>{existing ? (creating ? 'Saving stops…' : 'Save stops') : creating ? 'Creating…' : 'Create route'}</button></div>
  </form>;
}
