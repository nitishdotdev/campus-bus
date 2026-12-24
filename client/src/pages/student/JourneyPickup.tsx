import { useLayoutEffect, useRef, useState } from 'react';
import { formatKolkataTime, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api } from '../../lib/api';
import { atStop, stopArrival } from './studentArrival';
import type { BoardingPreference, RouteDto } from '../../lib/studentData';
import type { useApiData } from '../../lib/useApiData';
import { StatusBadge } from '../../components/StatusBadge';
import './journeyPickup.css';

type Preference = ReturnType<typeof useApiData<BoardingPreference>>;

/** A route change must not silently replace the student's saved stop. */
export function JourneyPickup({ route, bus, status, preferences, saving, setSaving }: {
  route: RouteDto;
  bus: BusLive;
  status: TrackingStatus;
  preferences: Preference;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const saved = preferences.data?.preference;
  const current = saved?.routeId === route.id ? route.stops.find(stop => stop.id === saved.stopId) : undefined;
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const selector = useRef<HTMLSelectElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!saving && restoreFocus.current) {
      restoreFocus.current = false;
      selector.current?.focus();
    }
  }, [saving]);
  const candidate = route.stops.find(stop => String(stop.id) === draft);
  const target = candidate ?? current;
  const preview = candidate && candidate.id !== current?.id;
  const next = bus.tripActive && !bus.completed ? route.stops.find(stop => stop.position === bus.nextStopIndex) : undefined;
  const stop = target ?? next;
  const estimate = status === 'LIVE' && bus.forecast?.stops.find(item => item.position === stop?.position);
  const reached = stop && atStop(bus, status, stop.position);
  const passed = bus.tripActive && stop && stop.position < bus.nextStopIndex;
  const lastReachedWithoutLive = Boolean(passed && !bus.completed && status !== 'LIVE' && stop && stop.position === bus.nextStopIndex - 1);
  const remaining = stop ? stop.position - bus.nextStopIndex : 0;

  async function save() {
    if (!candidate || saving || !preview) return;
    const preference = { routeId: route.id, stopId: candidate.id };
    const hadFocus = document.activeElement === submit.current;
    setSaving(true);
    setError('');
    try {
      await api('PUT', '/api/boarding-preference', preference);
      preferences.setData({ preference });
      preferences.reconcile();
      restoreFocus.current = hadFocus && (document.activeElement === document.body || document.activeElement === submit.current);
      setDraft('');
      setConfirmation(`Boarding stop saved at ${candidate.name}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save your stop. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="nb-pickup-guide">
      <div className="nb-pickup-line">
        <div>
          <span>{preview ? 'Preview' : target ? 'Your stop' : 'Next stop'}</span>
          <strong>{stop?.name ?? (bus.completed ? 'Route complete' : 'No next stop yet')}</strong>
          {target && next && !passed && <span>{remaining === 0 ? 'Next on the route'
            : `${remaining} ${remaining === 1 ? 'stop' : 'stops'} before yours · Next up ${next.name}`}</span>}
        </div>
        <div role="status" aria-atomic="true">
          <StatusBadge status={status} />
          {reached ? <strong>At stop</strong>
            : lastReachedWithoutLive ? <strong>Last reached · signal unavailable</strong>
            : passed ? <strong>Already passed</strong>
            : !bus.tripActive ? <strong>No active trip</strong>
            : bus.completed ? <strong>Route complete</strong>
            : estimate ? <>
              <strong>ETA <time dateTime={estimate.arrivalAt}>{formatKolkataTime(estimate.arrivalAt)} IST</time></strong>
              <span>{stopArrival(bus, status, estimate.position)}</span>
            </> : <span>{stopArrival(bus, status, stop?.position)}</span>}
        </div>
      </div>
      {route.stops.length > 0 && preferences.data && <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="nb-select-label">
          <span>Boarding stop</span>
          <select ref={selector} disabled={saving} value={candidate?.id ?? current?.id ?? ''} onChange={event => {
            setDraft(event.target.value);
            setConfirmation('');
            setError('');
          }}>
            {!current && <option value="">Choose a stop</option>}
            {route.stops.map(item => <option key={item.id} value={item.id}>{item.position + 1}. {item.name}</option>)}
          </select>
        </label>
        {preview && <button ref={submit} type="submit" className="nb-btn nb-btn-yellow" disabled={saving}>
          {saving ? 'Saving…' : saved && saved.routeId !== route.id ? 'Replace preferred route & stop' : 'Save stop'}
        </button>}
      </form>}
      <span className="sr-only" role="status">{confirmation}</span>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
