import L from 'leaflet';
import { STATUS_LABEL, type TrackingStatus } from '@campusbus/shared';
import './busPointer.css';

// The point of the pin is at (22, 39) inside a 44px tap target. Neither
// variable-length labels nor compass rotation affect this anchor.
function paint(root: HTMLElement, label: string, status: TrackingStatus, selected: boolean, heading?: number | null) {
  const pin = root.querySelector<HTMLElement>('.cb-pin')!;
  const code = pin.querySelector<HTMLElement>('.fleet-code')!;
  const compass = pin.querySelector<HTMLElement>('.cb-bearing')!;
  const classes = `cb-pin bus-marker bus-${status.toLowerCase()}${selected ? ' bus-selected is-selected' : ''}`;
  if (classes !== pin.className) pin.className = classes;
  const state = pin.querySelector<HTMLElement>('.fleet-state')!;
  if (state.textContent !== status) state.textContent = status;
  if (code.textContent !== label) code.textContent = label;
  const show = status === 'LIVE' && heading != null && Number.isFinite(heading);
  compass.hidden = !show;
  if (show) compass.style.transform = `rotate(${heading}deg)`;
}

export function busPointer(label: string, status: TrackingStatus, selected: boolean, heading?: number | null): L.DivIcon {
  const node = document.createElement('div');
  node.className = 'cb-motion';
  node.setAttribute('aria-hidden', 'true');
  node.innerHTML = `<div class="cb-pin">
    <svg viewBox="0 0 32 38" width="32" height="38" focusable="false">
      <path d="M16 36C13 32 2 25 2 16a14 14 0 1 1 28 0c0 9-11 16-14 20Z" fill="var(--pin)" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="8" y="7" width="16" height="16" rx="4" fill="currentColor"/>
      <rect x="10" y="10" width="12" height="6" rx="1" fill="var(--cb-pin-window)"/>
      <path d="M11 22v2m10-2v2" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
      <circle cx="12" cy="19.5" r="1.4" fill="var(--cb-pin-window)"/><circle cx="20" cy="19.5" r="1.4" fill="var(--cb-pin-window)"/>
    </svg>
    <i class="cb-bearing"></i><span class="fleet-code"></span><span class="fleet-state"></span></div>`;
  paint(node, label, status, selected, heading);
  return L.divIcon({
    className: 'cb-vehicle bus-marker-wrap fleet-marker-wrap',
    html: node, iconSize: [44, 44], iconAnchor: [22, 39], popupAnchor: [0, -36]
  });
}

export function stylePointer(marker: L.Marker, label: string, status: TrackingStatus, selected: boolean, heading?: number | null) {
  const title = `Bus ${label}, ${STATUS_LABEL[status]}`;
  marker.options.title = title;
  const root = marker.getElement();
  if (!root) return;
  paint(root, label, status, selected, heading);
  root.title = title;
  root.setAttribute('aria-label', title);
}

// Leaflet always owns the latest accepted fix. Only the inner artwork
// interpolates, never the tracked coordinate, camera or hit target.
export function movePointer(marker: L.Marker, point: L.LatLngExpression, map: L.Map) {
  const before = marker.getLatLng();
  const after = L.latLng(point);
  if (after.equals(before, 0)) return;
  marker.setLatLng(after);
  if (document.hidden || !map.hasLayer(marker)) return;
  const delta = map.latLngToLayerPoint(before).subtract(map.latLngToLayerPoint(after));
  const distance = Math.hypot(delta.x, delta.y);
  if (distance < 2 || distance > 96 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const glyph = marker.getElement()?.querySelector<HTMLElement>('.cb-motion');
  glyph?.animate?.([{ transform: `translate(${delta.x}px,${delta.y}px)` }, { transform: 'none' }],
    { duration: Math.min(420, 150 + distance * 4), easing: 'ease-out' });
}
