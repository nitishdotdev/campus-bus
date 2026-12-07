import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { TrackingStatus } from '@campusbus/shared';

export interface MapStop {
  name: string;
  lat: number;
  lng: number;
}

export interface MapBus {
  id: number;
  label: string;
  lat: number;
  lng: number;
  status: TrackingStatus;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function busIcon(label: string, status: TrackingStatus, selected: boolean): L.DivIcon {
  return L.divIcon({
    className: 'bus-marker-wrap',
    iconSize: [88, 30],
    iconAnchor: [44, 15],
    html: `<div class="bus-marker bus-${status.toLowerCase()}${selected ? ' bus-selected' : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="3" width="18" height="13" rx="2" fill="currentColor"/><rect x="5" y="6" width="14" height="5" fill="#fff"/><circle cx="7" cy="18" r="2" fill="currentColor"/><circle cx="17" cy="18" r="2" fill="currentColor"/></svg><span>${escapeHtml(label)}</span></div>`
  });
}

export interface LiveMapOptions {
  /** Bus currently chosen by the viewer; drawn with a selection outline. */
  selectedId?: number | null;
  /** Called with the bus id when a marker is clicked. Markers stay mouse-operated; keyboard users pick buses from lists. */
  onSelect?: (id: number) => void;
  /** Adds a "Recenter on selected bus" control. */
  recenterControl?: boolean;
  trackingControls?: boolean;
}

/**
 * Leaflet map with OpenStreetMap tiles. Bus markers are created once and moved with
 * setLatLng, so zoom and pan are never reset and markers never duplicate.
 * The view is fitted to the route only once, on first load.
 */
export function LiveMap({ stops, buses, label, selectedId = null, onSelect, recenterControl = false, trackingControls = false }: { stops: MapStop[]; buses: MapBus[]; label: string } & LiveMapOptions) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [follow, setFollow] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const stopLayerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<number, { marker: L.Marker; appearance: string }>>(new Map());
  const fittedRef = useRef(false);
  const onSelectRef = useRef(onSelect);
  const busesRef = useRef(buses);
  const [tileState, setTileState] = useState<'ok' | 'failed'>('ok');
  onSelectRef.current = onSelect;
  busesRef.current = buses;

  const recenter = () => {
    const map = mapRef.current;
    const bus = busesRef.current.find((b) => b.id === selectedId);
    if (map && bus) map.panTo([bus.lat, bus.lng]);
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const markers = markersRef.current;
    const map = L.map(containerRef.current, { scrollWheelZoom: true, zoomControl: true }).setView([28.6692, 77.4538], 14);
    // Tile failures never hide the bus positions or stops; they only add a notice.
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    })
      .on('tileerror', () => setTileState('failed'))
      .on('tileload', () => setTileState('ok'))
      .addTo(map);
    stopLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      fittedRef.current = false;
      markers.clear();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = stopLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    if (stops.length === 0) return;
    const latlngs = stops.map((s): [number, number] => [s.lat, s.lng]);
    // Route geometry is schematic: straight segments between stops, not road directions.
    L.polyline(latlngs, { color: '#111', weight: 5, dashArray: '10 8', opacity: 0.8 }).addTo(layer);
    stops.forEach((s, i) => {
      L.circleMarker([s.lat, s.lng], { radius: 7, color: '#111', weight: 3, fillColor: '#fffdf8', fillOpacity: 1 })
        .bindTooltip(`${i + 1}. ${escapeHtml(s.name)}`, { direction: 'top' })
        .addTo(layer);
    });
    if (!fittedRef.current) {
      map.fitBounds(L.latLngBounds(latlngs), { padding: [36, 36], maxZoom: 16 });
      fittedRef.current = true;
    }
  }, [stops]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<number>();
    for (const b of buses) {
      seen.add(b.id);
      const selected = b.id === selectedId;
      const appearance = JSON.stringify([b.label, b.status, selected]);
      const existing = markersRef.current.get(b.id);
      if (existing) {
        const last = existing.marker.getLatLng();
        if (last.lat !== b.lat || last.lng !== b.lng) existing.marker.setLatLng([b.lat, b.lng]);
        if (existing.appearance !== appearance) {
          existing.marker.options.title = `${b.label}, ${b.status}`;
          existing.marker.setIcon(busIcon(b.label, b.status, selected));
          existing.marker.setZIndexOffset(selected ? 1000 : 0);
          existing.appearance = appearance;
        }
      } else {
        const marker = L.marker([b.lat, b.lng], { icon: busIcon(b.label, b.status, selected), keyboard: false, title: `${b.label}, ${b.status}` });
        marker.on('click', () => onSelectRef.current?.(b.id));
        marker.addTo(map);
        markersRef.current.set(b.id, { marker, appearance });
      }
    }
    for (const [id, { marker }] of markersRef.current) {
      if (!seen.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    }
    if (!fittedRef.current && buses.length > 0 && stops.length === 0) {
      const first = buses[0]!;
      map.setView([first.lat, first.lng], 15);
      fittedRef.current = true;
    }
  }, [buses, stops.length, selectedId]);

  const selectedBus = buses.find((bus) => bus.id === selectedId);
  const followLat = selectedBus?.lat;
  const followLng = selectedBus?.lng;
  useEffect(() => {
    if (follow && followLat !== undefined && followLng !== undefined) {
      mapRef.current?.panTo([followLat, followLng], { animate: false });
    }
  }, [follow, followLat, followLng, selectedId]);

  useEffect(() => {
    if (!trackingControls) return;
    const syncFullscreen = () => {
      setFullscreen(document.fullscreenElement === wrapperRef.current);
      requestAnimationFrame(() => mapRef.current?.invalidateSize());
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, [trackingControls]);

  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  return (
    <>
      {(tileState === 'failed' || offline) && (
        <p className="alert alert-warn map-notice" role="status">
          {offline
            ? 'You are offline. Street map tiles need a connection. Bus positions below still update when you are back online.'
            : 'Map tiles could not load. Bus positions and stops are still shown, but the street background is missing.'}
        </p>
      )}
      <div className="live-map-wrap" ref={wrapperRef}>
        {trackingControls && (
          <div className="live-map-options">
            <button type="button" aria-pressed={follow} disabled={!selectedBus} onClick={() => setFollow(!follow)}>Follow bus</button>
            {typeof document !== 'undefined' && document.fullscreenEnabled && (
              <button type="button" onClick={async () => {
                setFullscreenError(false);
                try {
                  if (fullscreen) await document.exitFullscreen();
                  else await wrapperRef.current?.requestFullscreen();
                } catch {
                  setFullscreenError(true);
                }
              }}>{fullscreen ? 'Exit fullscreen' : 'Fullscreen'}</button>
            )}
            {fullscreenError && <span role="status">Fullscreen is unavailable.</span>}
          </div>
        )}
        <div ref={containerRef} className="live-map" role="region" aria-label={label} />
        {recenterControl && (
          <button type="button" className="live-map-recenter" onClick={recenter} disabled={selectedId === null || !buses.some((b) => b.id === selectedId)}>
            <span aria-hidden="true">◎</span> Recenter on selected bus
          </button>
        )}
      </div>
    </>
  );
}
