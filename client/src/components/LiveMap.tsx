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

function busIcon(label: string, status: TrackingStatus): L.DivIcon {
  return L.divIcon({
    className: 'bus-marker-wrap',
    iconSize: [88, 30],
    iconAnchor: [44, 15],
    html: `<div class="bus-marker bus-${status.toLowerCase()}" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16"><rect x="3" y="3" width="18" height="13" rx="2" fill="currentColor"/><rect x="5" y="6" width="14" height="5" fill="#fff"/><circle cx="7" cy="18" r="2" fill="currentColor"/><circle cx="17" cy="18" r="2" fill="currentColor"/></svg><span>${escapeHtml(label)}</span></div>`
  });
}

/**
 * Leaflet map with OpenStreetMap tiles. Bus markers are created once and moved with
 * setLatLng, so zoom and pan are never reset and markers never duplicate.
 * The view is fitted to the route only once, on first load.
 */
export function LiveMap({ stops, buses, label }: { stops: MapStop[]; buses: MapBus[]; label: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const stopLayerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<number, L.Marker>>(new Map());
  const fittedRef = useRef(false);
  const [tileState, setTileState] = useState<'ok' | 'failed'>('ok');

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
      const existing = markersRef.current.get(b.id);
      if (existing) {
        existing.setLatLng([b.lat, b.lng]);
        existing.setIcon(busIcon(b.label, b.status));
      } else {
        const marker = L.marker([b.lat, b.lng], { icon: busIcon(b.label, b.status), keyboard: false, title: b.label });
        marker.addTo(map);
        markersRef.current.set(b.id, marker);
      }
    }
    for (const [id, marker] of markersRef.current) {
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
  }, [buses, stops.length]);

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
      <div ref={containerRef} className="live-map" role="region" aria-label={label} />
    </>
  );
}
