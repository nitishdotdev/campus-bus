import { useIsDemo } from '../../lib/rolePath';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LiveMap, type MapStop, type StopPinEditor } from '../LiveMap';
import { api } from '../../lib/api';
import { checkStops, parseCoord, type StopDraft } from '../../lib/routeStops';
import { isValidPoint, type GeoPoint } from '../../lib/mapGeometry';
import { isReadTimeout, readSignal } from '../../lib/requestTimeout';
import { errText } from './adminShared';

const NO_BUSES: [] = [];
interface Road { geometry: GeoPoint[]; distanceM: number; durationS: number }
type Result = { key: string; state: 'loading' } | { key: string; state: 'ready'; road: Road }
  | { key: string; state: 'failed'; reason: string };

function isRoad(road: Road | null): road is Road {
  return !!road && Array.isArray(road.geometry) && road.geometry.length >= 2 &&
    road.geometry.every((point) => point && isValidPoint(point.lat, point.lng)) &&
    Number.isFinite(road.distanceM) && road.distanceM >= 0 && Number.isFinite(road.durationS) && road.durationS >= 0;
}

/** Source of truth is always the selected stops. Provider geometry and estimates are optional, transient previews. */
export function RoutePreview({ drafts, label, disabled, pinEditor }: { pinEditor?: StopPinEditor; drafts: StopDraft[]; label: string; disabled: boolean }) {
  const demo = useIsDemo();
  const checked = useMemo(() => checkStops(drafts, true), [drafts]);
  const stops = useMemo(() => drafts.flatMap((s, index): MapStop[] => {
    const lat = parseCoord(s.lat, -90, 90), lng = parseCoord(s.lng, -180, 180);
    return lat == null || lng == null || !isValidPoint(lat, lng) ? [] : [{ name: s.name.trim() || 'Unnamed stop', lat, lng, position: index }];
  }), [drafts]);
  const key = JSON.stringify(drafts.map(({ name, lat, lng }) => [name, lat, lng]));
  const [result, setResult] = useState<Result | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setResult(null);
    return () => { request.current?.abort(); request.current = null; };
  }, [key]);
  const current = result?.key === key ? result : null;
  const road = current?.state === 'ready' ? current.road : undefined;
  const preview = async () => {
    if (!checked.ok || disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResult({ key, state: 'loading' });
    try {
      const data = await api<Road>('POST', '/api/admin/route-builder/preview', {
        stops: checked.stops.map(({ position, name, lat, lng }) => ({ position, name, lat, lng }))
      }, readSignal(controller.signal));
      if (controller.signal.aborted) return;
      setResult(isRoad(data) ? { key, state: 'ready', road: data } : { key, state: 'failed', reason: 'The provider returned no usable road route.' });
    } catch (error) {
      if (!controller.signal.aborted) setResult({ key, state: 'failed', reason: isReadTimeout(error) ? 'The request timed out.' : errText(error) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  return <div className="route-builder-preview">
    <button type="button" className="admin-btn" onClick={() => void preview()} disabled={disabled || !checked.ok || current?.state === 'loading'}>
      {current?.state === 'loading' ? (demo ? 'Calculating simulated route…' : 'Finding a road route…') : (demo ? 'Preview simulated route' : 'Preview road route')}
    </button>
    <p className="admin-muted" role="status">
      {demo ? (!checked.ok ? 'Give each demo stop a name and coordinates.' :
        current?.state === 'failed' ? 'This simulated route is unavailable. Your stops can still be saved.' :
        current?.state === 'loading' ? 'Calculating straight-line legs between the demo stops.' :
        road ? `Simulated route: ${(road.distanceM / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} km along straight-line legs. These are not road directions.` :
        'Preview an illustrative route between the synthetic stops.') : (!checked.ok ? (checked.message.includes('distinct') ? checked.message : 'Give every stop a name and coordinates to preview the road route.') :
        current?.state === 'failed' ? `Road preview unavailable. ${current.reason} Only the schematic is shown; you can still save your stops.` :
        current?.state === 'loading' ? 'Requesting a road route. The map shows the schematic until a route is returned.' :
        road ? `Road preview: ${(road.distanceM / 1000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} km · about ${road.durationS < 60 ? 'less than 1 min' : `${Math.round(road.durationS / 60)} min`}. This is a routing estimate, not a timetable.` :
        'Schematic only. Preview the road route to see an estimated distance and travel time.')}
    </p>
    {(stops.length > 0 || (pinEditor && pinEditor.target >= 0)) && <LiveMap pinEditor={disabled ? undefined : pinEditor} stops={stops} buses={NO_BUSES} label={label} roadGeometry={road?.geometry}
      hideSchematic={stops.length !== drafts.length} fitStopEdits />}
  </div>;
}
