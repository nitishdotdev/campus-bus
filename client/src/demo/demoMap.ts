import L from 'leaflet';
import { openStreetMapTiles } from '../lib/mapGeometry';
import { demoLandmarks } from './geography';
import './demoMap.css';

/** Live street images only. Routes, vehicles, simulation and the offline corridor stay local. */
export function installDemoMap(map: L.Map, onError: () => void): void {
  const container = map.getContainer();
  container.classList.add('demo-corridor');
  map.attributionControl.addAttribution('&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · OSRM');
  map.setMaxZoom(18);
  let disposed = false;
  map.once('unload', () => {
    disposed = true;
    container.classList.remove('demo-corridor');
  });
  if (!navigator.onLine) {
    drawCorridor(map, onError);
    return;
  }
  // Only the visible Leaflet viewport, with ordinary HTTP caching and no prefetch.
  const tiles = openStreetMapTiles({ updateWhenIdle: true });
  // A failed tile returns to the bundled corridor, never to another tile provider.
  tiles.once('tileerror', () => {
    if (disposed) return;
    tiles.remove();
    drawCorridor(map, onError);
  });
  tiles.addTo(map);
}

function drawCorridor(map: L.Map, onError: () => void): void {
  let disposed = false;
  map.once('unload', () => { disposed = true; });
  void import('./demoStreets').then(({ default: lines }) => {
    if (disposed) return;
    const renderer = L.canvas({ pane: 'tilePane', padding: 0.2 });
    const draw = (kind: keyof typeof lines, color: string, weight: number, dashArray?: string) => {
      const points = lines[kind].map(line => line.map(([lat, lng]): [number, number] =>
        [(2_865_000 + lat) / 1e5, (7_732_000 + lng) / 1e5]));
      L.polyline(points, { renderer, interactive: false, color, weight, dashArray, opacity: 1 }).addTo(map);
    };
    draw('water', '#80c8ef', 10);
    draw('minor', '#fffdf8', 1.5);
    draw('rail', '#aba89c', 1.5, '4 4');
    draw('street', '#fffdf8', 3);
    draw('road', '#c7b9a1', 6);
    draw('road', '#fff7d8', 4);
    // Keep labels apart even on a phone. Leaflet handles pan; only zoom changes spacing.
    const labels = L.layerGroup().addTo(map);
    const showNames = () => {
      labels.clearLayers();
      const zoom = map.getZoom();
      const step = zoom >= 15 ? 1 : zoom >= 14 ? 2 : zoom >= 13 ? 3 : 0;
      if (!step) return;
      demoLandmarks.forEach((stop, index) => {
        if (index % step) return;
        const icon = L.divIcon({
          className: 'demo-place', iconSize: [110, 20], iconAnchor: [55, -12],
          html: stop.name.replace(/ Metro$/, '')
        });
        L.marker([stop.lat, stop.lng], { icon, interactive: false, keyboard: false, pane: 'shadowPane' }).addTo(labels);
      });
    };
    showNames();
    map.on('zoomend', showNames);
    map.once('unload', () => map.off('zoomend', showNames));
  }).catch(() => { if (!disposed) onError(); });
}

// Both maps have existing keyboard, focus, and overlapping bus selection handlers. Preserve those
// nodes across telemetry updates; keep the drawn pin's tip at the actual Leaflet coordinate.
export function demoPin(selected: boolean, title: string): L.DivIcon {
  const pin = document.createElement('div');
  pin.className = 'demo-bus-pin';
  pin.setAttribute('aria-hidden', 'true');
  pin.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="16" rx="4"/><path d="M4 12h16M8 3h8M7 19v3m10-3v3M8 15v1m8-1v1"/></svg>';
  pin.title = title;
  return L.divIcon({
    className: 'demo-bus-hit' + (selected ? ' demo-chosen' : ''),
    iconSize: [44, 44], iconAnchor: [22, 42], html: pin
  });
}

export function updateDemoPin(marker: L.Marker, selected: boolean, title: string): void {
  const el = marker.getElement();
  if (!el) return;
  el.classList.toggle('demo-chosen', selected);
  el.title = title;
  el.setAttribute('aria-label', title);
  const pin = el.querySelector<HTMLElement>('.demo-bus-pin');
  if (pin) pin.title = title;
}
