import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import type { BusLive } from '@campusbus/shared';
import { isValidPoint } from './mapGeometry';
import { enableBusMarkerKeys } from './mapMarkerSelection';
import { keepPressOffMap } from './markerPress';
import './fleetClusters.css';

const CELL = 80;
type Group = { members: BusLive[]; bounds: L.LatLngBounds };
type Cluster = { marker: L.Marker; group: Group };

// A depot can have hundreds of buses on one coordinate even at maximum zoom.
// Limit DOM work to a single page and keep all labels as text nodes.
function chooseMember(map: L.Map, group: Group, describe: (bus: BusLive) => string, select: (id: number) => void) {
  const panel = document.createElement('div');
  const popup = L.popup({ maxWidth: 235, maxHeight: 230 })
    .setLatLng(group.bounds.getCenter()).setContent(panel);
  function render(offset: number) {
    panel.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = `Choose a bus · ${offset + 1}–${Math.min(offset + 8, group.members.length)} of ${group.members.length}`;
    panel.append(heading);
    const button = (label: string, action: () => void) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btn fleet-cluster-choice';
      item.textContent = label;
      item.onclick = action;
      panel.append(item);
    };
    for (const bus of group.members.slice(offset, offset + 8)) {
      button(`${describe(bus)} · #${bus.busId}`, () => { popup.remove(); select(bus.busId); });
    }
    if (offset > 0) button('Previous', () => render(offset - 8));
    if (offset + 8 < group.members.length) button('Next', () => render(offset + 8));
    if (!popup.isOpen()) popup.openOn(map);
    else popup.update();
    const scroller = panel.closest('.leaflet-popup-content');
    if (scroller) scroller.scrollTop = 0;
    panel.querySelector('button')?.focus({ preventScroll: true });
  }
  render(0);
  return popup;
}

/** Group by world pixels, so a pan cannot reshuffle groups. Fit and route logic still see the entire fleet. */
export function useFleetClusters(
  mapRef: RefObject<L.Map | null>, enabled: boolean, buses: BusLive[], selectedId: number | null,
  onSelect: (id: number | null) => void, describeBus?: (bus: BusLive) => string, ready = true
) {
  const [viewport, setViewport] = useState<{ map: L.Map; zoom: number; bounds: L.Bounds } | null>(null);
  const clusters = useRef(new Map<string, Cluster>());
  const handlers = useRef({ onSelect, describeBus });
  handlers.current = { onSelect, describeBus };
  const picker = useRef<{ popup: L.Popup; key: string; ids: Set<number> } | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!enabled || !ready || !map) return;
    const entries = clusters.current;
    let frame = 0;
    const measure = () => {
      const { min, max } = map.getPixelBounds();
      if (min && max) setViewport({ map, zoom: map.getZoom(),
        bounds: L.bounds(min.subtract([CELL, CELL]), max.add([CELL, CELL])) });
    };
    const scheduleMeasure = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const measureNow = () => {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      measure();
    };
    measure();
    map.on('move', scheduleMeasure);
    map.on('moveend resize', measureNow);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      map.off('move', scheduleMeasure);
      map.off('moveend resize', measureNow);
      picker.current?.popup.remove();
      picker.current = null;
      for (const entry of entries.values()) entry.marker.remove();
      entries.clear();
    };
  }, [enabled, ready, mapRef]);

  const activeViewport = viewport?.map === mapRef.current ? viewport : null;
  const { singles, groups } = useMemo(() => {
    const groups = new Map<string, Group>();
    const singles: BusLive[] = [];
    if (!enabled || !activeViewport) return { singles: enabled ? singles : buses, groups };
    const { map, zoom, bounds } = activeViewport;
    for (const bus of buses) {
      const p = bus.position;
      if (!p || !isValidPoint(p.lat, p.lng)) continue;
      if (bus.busId === selectedId) { singles.push(bus); continue; }
      const point = map.project([p.lat, p.lng], zoom);
      if (!bounds.contains(point)) continue;
      const key = `${zoom}/${Math.floor(point.x / CELL)}/${Math.floor(point.y / CELL)}`;
      const group = groups.get(key) ?? { members: [] as BusLive[], bounds: L.latLngBounds([]) };
      group.members.push(bus);
      group.bounds.extend([p.lat, p.lng]);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      if (group.members.length === 1) {
        singles.push(group.members[0]!);
        groups.delete(key);
      }
    }
    return { singles, groups };
  }, [enabled, activeViewport, buses, selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!enabled || !ready || !map || map !== activeViewport?.map) return;
    // The picker represents a snapshot at click time. GPS can move a
    // member while the user is reading it, but filters, revocation,
    // group dissolution, or selecting one of its members close it.
    if (picker.current) {
      const visibleIds = new Set(buses.map(bus => bus.busId));
      const { popup, key, ids } = picker.current;
      const shouldClose = !groups.has(key)
        || (selectedId !== null && ids.has(selectedId))
        || [...ids].some(id => !visibleIds.has(id));
      if (shouldClose) popup.remove();
    }
    const entries = clusters.current;
    for (const [key, entry] of entries) {
      if (!groups.has(key)) { entry.marker.remove(); entries.delete(key); }
    }
    for (const [key, group] of groups) {
      const title = `${group.members.length} buses · expand group`;
      let entry = entries.get(key);
      if (!entry) {
        const marker = L.marker(group.bounds.getCenter(), {
          icon: L.divIcon({ className: 'fleet-cluster', iconSize: [48, 48] }),
          autoPanOnFocus: false, title
        });
        keepPressOffMap(marker);
        const expand = () => {
          const current = entries.get(key)?.group;
          if (!current) return;
          const zoom = map.getBoundsZoom(current.bounds, false, L.point(80, 80));
          if (zoom > map.getZoom() && !current.bounds.getNorthEast().equals(current.bounds.getSouthWest())) {
            map.fitBounds(current.bounds, { padding: [40, 40], animate: false });
          } else {
            const popup = chooseMember(map, current, bus => handlers.current.describeBus?.(bus) ?? bus.busCode,
              id => handlers.current.onSelect(id));
            picker.current = { popup, key, ids: new Set(current.members.map(bus => bus.busId)) };
            popup.once('remove', () => { if (picker.current?.popup === popup) picker.current = null; });
          }
        };
        marker.on('click', expand).addTo(map);
        enableBusMarkerKeys(marker, title, expand);
        entry = { marker, group };
        entries.set(key, entry);
      }
      entry.group = group;
      const center = group.bounds.getCenter();
      if (!entry.marker.getLatLng().equals(center)) entry.marker.setLatLng(center);
      const element = entry.marker.getElement();
      if (element && element.textContent !== String(group.members.length)) {
        element.textContent = String(group.members.length);
        element.title = title;
        element.setAttribute('aria-label', title);
      }
    }
  }, [enabled, ready, groups, mapRef, activeViewport, buses, selectedId]);
  return singles;
}
