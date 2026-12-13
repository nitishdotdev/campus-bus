import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { isValidPoint } from '../../lib/mapGeometry';
import { isReadTimeout, readSignal } from '../../lib/requestTimeout';
import { errText, Notice } from './adminShared';

export interface PlaceMatch { label: string; lat: number; lng: number }
type Search = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'results'; matches: PlaceMatch[] };

export function usePlaceLookup(query: string, disabled: boolean, near?: { lat: number; lng: number }) {
  const [search, setSearch] = useState<Search | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const clearSearch = () => { pending.current?.abort(); pending.current = null; setSearch(null); };
  const find = async () => {
    if (disabled || pending.current || query.trim().length < 2) return;
    const controller = new AbortController();
    pending.current = controller;
    setSearch({ kind: 'loading' });
    try {
      const data = await api<{ matches: PlaceMatch[] }>('POST', '/api/admin/route-builder/geocode', { query: query.trim(), ...(near && isValidPoint(near.lat, near.lng) ? { near } : {}) }, readSignal(controller.signal));
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.matches)) { setSearch({ kind: 'error', text: 'The service returned an unusable place list.' }); return; }
      setSearch({ kind: 'results', matches: data.matches.filter((m) => m && typeof m.label === 'string' && m.label.trim() && isValidPoint(m.lat, m.lng)) });
    } catch (error) {
      if (!controller.signal.aborted) setSearch({ kind: 'error', text: isReadTimeout(error) ? 'The request timed out.' : errText(error) });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return { search, find, clearSearch };
}

export function FindPlaces({ query, disabled, lookup }: {
  query: string; disabled: boolean; lookup: ReturnType<typeof usePlaceLookup>;
}) {
  const finding = lookup.search?.kind === 'loading';
  return <button type="button" className="admin-btn" onClick={() => void lookup.find()}
    disabled={disabled || query.trim().length < 2 || finding}>
    {finding ? 'Finding places…' : 'Find places'}
  </button>;
}

export function PlaceMatches({ search, label, disabled, onSelect }: {
  search: Search | null; label: string; disabled: boolean; onSelect: (match: PlaceMatch) => void;
}) {
  if (search?.kind === 'error') return <Notice tone="error">Place search unavailable. {search.text} Enter verified coordinates instead.</Notice>;
  if (search?.kind !== 'results') return null;
  return <>
    <p role="status">{search.matches.length ? 'Choose the correct place from the matches.' : 'No matching places. Refine the name or enter verified coordinates.'}</p>
    {search.matches.length > 0 && <ul className="route-builder-matches" aria-label={`${label} place matches`}>
      {search.matches.map((match, i) => <li key={i}><button className="admin-btn" type="button" disabled={disabled} onClick={() => onSelect(match)}>
        {match.label} <span>({match.lat}, {match.lng})</span>
      </button></li>)}
    </ul>}
  </>;
}

/** The caller keys this control to the current editor row and its draft values. */
export function ExistingStopPlaceLookup({ query, label, disabled, onSelect }: {
  query: string; label: string; disabled: boolean; onSelect: (match: PlaceMatch) => void;
}) {
  const lookup = usePlaceLookup(query, disabled);
  return <div className="route-builder-stop-lookup">
    <FindPlaces query={query} disabled={disabled} lookup={lookup} />
    <PlaceMatches search={lookup.search} label={label} disabled={disabled} onSelect={(match) => { lookup.clearSearch(); onSelect(match); }} />
  </div>;
}
