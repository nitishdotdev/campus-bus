import { demoRoadLegs } from '../../demo/geography';
import { demoBusName } from '../../demo/fixtures';
import { demoPin, installDemoMap, updateDemoPin } from '../../demo/demoMap';
import { useIsDemo } from '../../lib/rolePath';
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { busPointer, movePointer, stylePointer } from '../../lib/busPointer';
import { useFleetClusters } from '../../lib/useFleetClusters';
import { pushDialog } from '../../lib/dialogStack';
import './fleetControls.css';
import { keepPressOffMap } from '../../lib/markerPress';
import { chooseBusMarker, enableBusMarkerKeys } from '../../lib/mapMarkerSelection';
import 'leaflet/dist/leaflet.css';
import '../../styles/admin.css';
import { formatKolkataDateTime, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { etaText } from './adminShared';
import { SCHEMATIC_NOTE, WORLD_VIEW, WORLD_ZOOM, escapeHtml, firstValidPoint, fitInitialView, isValidPoint, osmTileLayer, routeColorMap, stopsSignature } from '../../lib/mapGeometry';

export interface FleetRouteStops {
  routeId: number;
  routeCode: string;
  stops: { name: string; lat: number; lng: number }[];
}

export interface FleetMapProps {
  /** Buses with a position only. Buses without an accepted fix are never placed on the map. */
  buses: BusLive[];
  statusOf: (bus: BusLive) => TrackingStatus;
  /** Ordered stops per route, drawn as schematic straight legs. */
  routes: FleetRouteStops[];
  selectedId: number | null;
  onSelect: (busId: number | null) => void;
  onOpenDetails: (busId: number) => void;
  describeBus?: (bus: BusLive) => string;
  /** Increment to fit the view to every bus and route. Fitting never happens on GPS updates. */
  fitToken: number;
  fitOverviewOnResize?: boolean;
  follow?: boolean;
  onStartFollow?: () => void;
  onPauseFollow?: () => void;
  /** Re-selecting the same bus after manually panning away should reveal it again. */
  focusToken?: number;
  nowMs?: number;
  label: string;
}

function popupLiftPx(map: L.Map, popup: L.Popup | null): number {
  const height = popup?.getElement()?.offsetHeight ?? 0;
  if (!height) return 0;
  return Math.max(0, Math.min(map.getSize().y / 2 - 40, height / 2 + 20));
}

function liftedCenter(map: L.Map, point: L.LatLngExpression, popup: L.Popup | null, zoom = map.getZoom()): L.LatLng {
  const lift = popupLiftPx(map, popup);
  return lift ? map.unproject(map.project(point, zoom).subtract([0, lift]), zoom) : L.latLng(point);
}

function popupRows(bus: BusLive, status: TrackingStatus, nowMs: number, demo: boolean) {
  const p = bus.position;
  const eta = bus.completed ? 'Route complete' : !demo && bus.tripActive && status !== 'LIVE' ? 'Unavailable' : bus.tripActive ? etaText(bus.etaToNextStopS, bus.etaUncertaintyS, bus.forecast?.confidence) : 'No active trip';
  const speed = p?.speedMps !== null && p?.speedMps !== undefined ? `${Math.round(p.speedMps * 3.6)} km/h` : 'Not reported';
  const fixTime = p ? (demo ? Date.parse(p.receivedAt) : Math.min(Date.parse(p.receivedAt), Date.parse(p.recordedAt))) : 0;
  const age = p ? `${Math.max(0, Math.round((nowMs - fixTime) / 1000))} s ago` : 'No accepted fix';
  const rows: [string, string][] = [
    ['Bus', bus.busCode],
    ['Registration', bus.registrationNumber ?? 'Not recorded in CampusBus'],
    ['Driver', bus.driverName ?? 'Unassigned'],
    ['Route', bus.routeCode ?? 'None assigned'],
    ['Trip', bus.tripActive ? 'Running' : 'No active trip'],
    ['Next stop', bus.nextStopName ?? (bus.completed ? 'Route complete' : 'Unavailable')],
    ['ETA', eta],
    ['Tracking', status],
    ['Last accepted fix', p ? `${formatKolkataDateTime(p.receivedAt)} · captured ${age}` : 'No accepted fix yet'],
    ['GPS accuracy', p && Number.isFinite(p.accuracyM) && p.accuracyM >= 0 ? `±${Math.ceil(p.accuracyM)} m, device-reported` : 'Unavailable'],
    ['Speed', status === 'LIVE' ? speed : 'Unavailable']
  ];
  if (demo) return [
    ['Next stop', bus.nextStopName ?? 'No upcoming stop'],
    ['ETA', status === 'LIVE' ? eta : 'Unavailable'],
    ['Simulated', status.toLowerCase() + ' · ' + age],
    ['Driver', bus.driverName ?? 'Unassigned'],
    ['Speed', status === 'LIVE' ? speed : 'Unavailable']
  ] as [string, string][];
  return rows;
}

function popupHtml(bus: BusLive, rows: [string, string][], demo: boolean): string {
  const title = demo ? (demoBusName(bus.busId, bus.busCode) ?? 'Bus') + ' · ' + bus.busCode : 'Bus ' + bus.busCode;
  const list = rows.map(([k, v]) => `<div class="fleet-pop-row"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
  return `<div class="fleet-pop">
    <h3 class="fleet-pop-title">${escapeHtml(title)}</h3>
    <dl class="fleet-pop-list">${list}</dl>
    ${demo ? '' : '<p class="fleet-pop-note">Device GPS · location is approximate.</p>'}
    <button type="button" class="admin-btn admin-btn-primary fleet-pop-details" data-bus-id="${bus.busId}">View bus details</button>
  </div>`;
}

/**
 * Admin fleet map. Markers are created once per bus and moved with setLatLng, so the view never
 * resets on a GPS update. Selecting a marker opens its details or a picker for overlapping buses.
 * The same buses can be chosen from the table beside the map. The fleet overview can refit on resize until the operator moves the camera.
 */
export function FleetMap({ buses, statusOf, routes, selectedId, onSelect, onOpenDetails, describeBus, fitToken, fitOverviewOnResize = false, follow: controlledFollow, onStartFollow, onPauseFollow, focusToken = 0, nowMs, label }: FleetMapProps) {
  const demo = useIsDemo();
  const selectedBus = buses.find(bus => bus.busId === selectedId);
  const [localFollow, setLocalFollow] = useState<number | null>(null);
  const canFollow = Boolean(selectedBus?.tripActive && selectedBus.tripId !== null);
  const follow = canFollow && (controlledFollow ?? (localFollow !== null && selectedBus?.tripId === localFollow));
  const pause = () => {
    setLocalFollow(null);
    onPauseFollow?.();
  };
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (expanded && panel) return pushDialog({ backdrop: panel, panel, close: () => setExpanded(false) });
  }, [expanded]);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<number, { marker: L.Marker; signature: string; map: L.Map }>>(new Map());
  const popupRef = useRef<L.Popup | null>(null);
  const fittedRef = useRef(false);
  const seenFix = useRef(false);
  const overviewRef = useRef(true);
  const programmaticRef = useRef(false);
  const withProgrammaticCamera = <T,>(run: () => T): T => {
    programmaticRef.current = true;
    try { return run(); } finally { programmaticRef.current = false; }
  };
  const handlersRef = useRef({ onSelect, onOpenDetails, describeBus, follow, onPauseFollow });
  handlersRef.current = { onSelect, onOpenDetails, describeBus, follow, onPauseFollow: pause };
  useEffect(() => {
    if (localFollow !== null && (!canFollow || selectedBus?.tripId !== localFollow)) setLocalFollow(null);
    if (controlledFollow && !canFollow) handlersRef.current.onPauseFollow?.();
  }, [localFollow, controlledFollow, canFollow, selectedBus?.tripId]);
  const [tileState, setTileState] = useState<'ok' | 'failed'>('ok');
  const [mapReady, setMapReady] = useState(false);
  const routesRef = useRef(routes);
  routesRef.current = routes;
  const busesRef = useRef(buses);
  busesRef.current = buses;

  // Route layers are rebuilt only when route content changes, not when the parent passes a new array.
  const routesKey = useMemo(() => routes.map(r => `${r.routeId}#${r.routeCode}#${stopsSignature(r.stops)}`).join('||'), [routes]);
  const selectedRoute = selectedBus?.routeId;
  const routeToFit = routes.find(route => route.routeId === selectedRoute);
  const recenter = () => {
    const map = mapRef.current;
    const position = selectedBus?.position;
    if (!map || !position || !isValidPoint(position.lat, position.lng)) return;
    const zoom = Math.max(15, map.getZoom());
    // Leave room above the pointer for the selected bus's detail sheet.
    withProgrammaticCamera(() => map.setView(liftedCenter(map, [position.lat, position.lng], popupRef.current, zoom), zoom, { animate: false }));
  };
  const colors = useMemo(() => routeColorMap(routes.map((r) => r.routeCode)), [routes]);
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const hasMapData = useMemo(
    () => buses.some((b) => b.position && isValidPoint(b.position.lat, b.position.lng)) || routes.some((r) => r.stops.some((s) => isValidPoint(s.lat, s.lng))),
    [buses, routes]
  );

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const container = containerRef.current;
    const markers = markersRef.current;
    // Start from real data: the first valid bus position or route stop. With none, show the neutral regional overview.
    const start = firstValidPoint([...busesRef.current.flatMap((b) => (b.position ? [b.position] : [])), ...routesRef.current.flatMap((r) => r.stops)]);
    const map = L.map(container, {
      scrollWheelZoom: true,
      zoomControl: true,
      // The demo corridor is narrow: whole-step snapping can halve the useful map width.
      zoomSnap: demo ? 0.25 : 1
    });
    if (start) map.setView([start.lat, start.lng], 14);
    else map.setView(WORLD_VIEW, WORLD_ZOOM);
    if (demo) installDemoMap(map, () => setTileState('failed'));
    else osmTileLayer(setTileState).addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    map.on('click', () => handlersRef.current.onSelect(null));
    // Manual camera gestures pause follow; programmatic camera moves are guarded.
    const pauseIfFollowing = () => {
      if (handlersRef.current.follow) handlersRef.current.onPauseFollow?.();
    };
    const pauseOnInput = (event: Event) => {
      if (event.type === 'click' && !(event.target instanceof Element && event.target.closest('.leaflet-control-zoom'))) return;
      if (event instanceof KeyboardEvent && !['+', '-', '=', '_', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      pauseIfFollowing();
    };
    map.on('dragstart', pauseIfFollowing);
    map.on('dblclick', pauseIfFollowing);
    map.on('zoomstart', () => {
      if (!programmaticRef.current) pauseIfFollowing();
    });
    container.addEventListener('wheel', pauseOnInput, { passive: true });
    container.addEventListener('click', pauseOnInput);
    container.addEventListener('keydown', pauseOnInput);
    fittedRef.current = false;
    seenFix.current = false;
    overviewRef.current = true;
    map.on('movestart', () => { overviewRef.current = false; });
    mapRef.current = map;
    setMapReady(true);
    // Hidden, resized or re-laid-out containers (tabs, drawers, fullscreen) need Leaflet to re-measure.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const refit = overviewRef.current && (demo || (fitOverviewOnResize && !popupRef.current?.isOpen() && !handlersRef.current.follow));
      map.invalidateSize({ pan: !demo, animate: false });
      if (!demo && popupRef.current?.isOpen()) {
        const popup = popupRef.current;
        popup.options.maxHeight = Math.max(100, map.getSize().y - 160);
        popup.options.maxWidth = Math.max(150, Math.min(280, map.getSize().x - 65));
        popup.options.autoPan = handlersRef.current.follow;
        popup.update();
      }
      if (refit && container.clientWidth && container.clientHeight) {
        fittedRef.current = withProgrammaticCamera(() => fitAll(map, busesRef.current, routesRef.current));
        overviewRef.current = true;
      }
    });
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      container.removeEventListener('wheel', pauseOnInput);
      container.removeEventListener('click', pauseOnInput);
      container.removeEventListener('keydown', pauseOnInput);
      // Stop any pan or zoom in progress, then remove markers explicitly, so no animation or marker outlives the map.
      map.stop();
      for (const entry of markers.values()) entry.marker.remove();
      markers.clear();
      map.remove();
      mapRef.current = null;
      routeLayerRef.current = null;
      popupRef.current = null;
      setMapReady(false);
    };
  }, [demo, fitOverviewOnResize]);

  // Route geometry: schematic legs between ordered stops, one colour per route, with numbered stops.
  useEffect(() => {
    const map = mapRef.current;
    const layer = routeLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const routeColors = colorsRef.current;
    for (const route of routesRef.current) {
      const stops = route.stops.filter((s) => isValidPoint(s.lat, s.lng));
      if (stops.length < 2) continue;
      const color = routeColors.get(route.routeCode) ?? '#111';
      const legs = demo && stops.length === route.stops.length ? demoRoadLegs(stops) : null;
      const latlngs = (legs?.flat() ?? stops).map((s): [number, number] => [s.lat, s.lng]);
      const focus = route.routeId === selectedRoute;
      const muted = selectedRoute != null && !focus;
      const line = L.polyline(latlngs, { className: 'fleet-route', color, weight: focus ? 7 : 5, dashArray: legs ? undefined : '10 8', opacity: muted ? 0.3 : legs ? 0.7 : 0.9 })
        .bindTooltip(`Route ${escapeHtml(route.routeCode)}${legs ? ' (simulated)' : ' (schematic, straight legs)'}`, { sticky: true })
        .addTo(layer);
      line.getElement()?.setAttribute('data-route-id', String(route.routeId));
      stops.forEach((s, i) => {
        L.circleMarker([s.lat, s.lng], { radius: focus ? 9 : 7, color, weight: 3, opacity: muted ? 0.3 : 1, fillColor: '#fffdf8', fillOpacity: muted ? 0.5 : 1 })
          .bindTooltip(`${escapeHtml(route.routeCode)} ${i + 1}. ${escapeHtml(s.name)}`, { direction: 'top' })
          .addTo(layer);
      });
    }
  }, [routesKey, selectedRoute, mapReady, demo]);

  // Some routes arrive after the bus snapshot. Retain the user's viewport after a pan.
  useEffect(() => {
    if (demo && overviewRef.current) fittedRef.current = false;
  }, [demo, routesKey]);

  const visibleBuses = useFleetClusters(mapRef, !demo && buses.length >= 30, buses, selectedId, onSelect, describeBus, mapReady);

  // Bus markers: create, move, restyle in place or remove. Existing marker elements are kept so pointer targets survive updates.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<number>();
    for (const bus of visibleBuses) {
      if (!bus.position || !isValidPoint(bus.position.lat, bus.position.lng)) continue;
      seen.add(bus.busId);
      const status = statusOf(bus);
      const selected = bus.busId === selectedId;
      const title = demo ? `${demoBusName(bus.busId, bus.busCode) ?? 'Bus'} · ${bus.busCode}, simulated ${status.toLowerCase()}` : `Bus ${bus.busCode}, ${status}`;
      const heading = !demo && status === 'LIVE' && (bus.position.speedMps ?? 0) >= 1 ? bus.position.headingDeg : null;
      const signature = `${bus.busCode}|${status}|${selected ? 1 : 0}|${heading}`;
      let entry = markersRef.current.get(bus.busId);
      if (entry && entry.map !== map) {
        // Left over from an earlier map instance: discard it rather than move it.
        entry.marker.remove();
        markersRef.current.delete(bus.busId);
        entry = undefined;
      }
      const latlng: [number, number] = [bus.position.lat, bus.position.lng];
      if (entry) {
        if (!entry.marker.getLatLng().equals(latlng, 0)) {
          if (demo || status !== 'LIVE') entry.marker.setLatLng(latlng);
          else movePointer(entry.marker, latlng, map);
        }
        if (entry.signature !== signature) {
          if (demo) updateDemoPin(entry.marker, selected, title);
          else stylePointer(entry.marker, bus.busCode, status, selected, heading);
          entry.marker.setZIndexOffset(selected ? 1000 : 0);
          entry.signature = signature;
        }
      } else {
        const marker = L.marker(latlng, { icon: demo ? demoPin(selected, title) : busPointer(bus.busCode, status, selected, heading), zIndexOffset: selected ? 1000 : 0, title, alt: title, autoPanOnFocus: false });
        // A press on a bus must not move focus to the map container (see keepPressOffMap).
        keepPressOffMap(marker);
        const select = () => {
          const choices = busesRef.current.flatMap((candidate) => {
            const entry = markersRef.current.get(candidate.busId);
            return entry ? [{ id: candidate.busId, label: handlersRef.current.describeBus?.(candidate) ?? candidate.busCode,
              marker: entry.marker }] : [];
          });
          chooseBusMarker(map, { id: bus.busId, label: bus.busCode, marker }, choices, (id) => {
            if (markersRef.current.has(id)) handlersRef.current.onSelect(id);
          });
        };
        marker.on('click', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          select();
        });
        marker.addTo(map);
        enableBusMarkerKeys(marker, title, select);
        markersRef.current.set(bus.busId, { marker, signature, map });
      }
    }
    for (const [id, entry] of markersRef.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    }
    const firstFix = !demo && !seenFix.current && buses.some(bus =>
      bus.position && isValidPoint(bus.position.lat, bus.position.lng));
    if (firstFix) seenFix.current = true;
    if ((firstFix && overviewRef.current) || !fittedRef.current) {
      fittedRef.current = withProgrammaticCamera(() => fitAll(map, buses, routes));
      overviewRef.current = true;
    }
  }, [buses, visibleBuses, statusOf, selectedId, routes, mapReady, demo]);

  const previousFocus = useRef(focusToken);
  const previousFollow = useRef(false);

  // Popup for the selected bus. Its content is refreshed as new data arrives while it is open.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const bus = selectedId === null ? undefined : buses.find((b) => b.busId === selectedId);
    if (!bus?.position || !isValidPoint(bus.position.lat, bus.position.lng)) {
      // A newly selected bus without a fix still belongs in the inspector.
      popupRef.current?.off('remove');
      popupRef.current?.remove();
      popupRef.current = null;
      return;
    }
    const entry = markersRef.current.get(bus.busId);
    if (!entry) return;
    const refocus = focusToken !== previousFocus.current || (follow && !previousFollow.current);
    previousFocus.current = focusToken;
    previousFollow.current = follow;
    const rows = popupRows(bus, statusOf(bus), nowMs ?? Date.now(), demo);
    if (!popupRef.current) {
      popupRef.current = L.popup({ offset: demo ? [0, 7] : [0, -40], closeButton: true, autoPan: true, className: 'fleet-popup', maxWidth: Math.max(150, Math.min(280, map.getSize().x - 65)), maxHeight: Math.max(100, map.getSize().y - (demo ? 100 : 160)) });
      popupRef.current.on('remove', () => {
        handlersRef.current.onSelect(null);
      });
    }
    const popup = popupRef.current;
    const previous = popup.getElement()?.querySelector<HTMLButtonElement>('.fleet-pop-details');
    const changed = !popup.isOpen() || previous?.dataset.busId !== String(bus.busId);
    // Leaflet auto-pans on every content refresh by default. Pan once on selection,
    // then update values in place so the map and keyboard focus stay put.
    popup.options.autoPan = demo ? changed || follow || refocus : false;
    const point = demo ? entry.marker.getLatLng() : L.latLng(bus.position.lat, bus.position.lng);
    if (changed) {
      const html = popupHtml(bus, rows, demo);
      // Preserve button listeners and live values when Leaflet reflows on resize.
      const content = document.createElement('div');
      content.innerHTML = html;
      popup.setLatLng(point).setContent(demo ? html : content);
      if (!popup.isOpen()) popup.openOn(map);
      if (!demo) {
        const zoom = Math.max(15, map.getZoom());
        withProgrammaticCamera(() => map.setView(liftedCenter(map, point, popup, zoom), zoom, { animate: false }));
      }
      const button = popup.getElement()?.querySelector<HTMLButtonElement>('.fleet-pop-details');
      if (button) button.onclick = () => {
        setExpanded(false);
        handlersRef.current.onOpenDetails(bus.busId);
      };
    } else {
      if (!demo) {
        const title = popup.getElement()?.querySelector('.fleet-pop-title');
        if (title && title.textContent !== `Bus ${bus.busCode}`) title.textContent = `Bus ${bus.busCode}`;
      }
      popup.getElement()?.querySelectorAll('.fleet-pop-row dd').forEach((dd, index) => {
        const text = rows[index]?.[1];
        if (text !== undefined && text !== dd.textContent) dd.textContent = text;
      });
      if (refocus) {
        if (!demo) {
          const zoom = Math.max(15, map.getZoom());
          withProgrammaticCamera(() => map.setView(liftedCenter(map, point, popup, zoom), zoom, { animate: false }));
        }
        popup.setLatLng(point);
      } else if (!popup.getLatLng()?.equals(point, 0)) {
        if (!demo && follow) {
          popup.options.autoPan = false;
          map.panTo(liftedCenter(map, point, popup), {
            animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 0.25
          });
        }
        popup.setLatLng(point);
      }
    }
    popup.options.autoPan = follow;
  }, [buses, visibleBuses, selectedId, statusOf, follow, focusToken, nowMs, demo]);

  // Explicit fit requests only. Changing the token is the sole trigger.
  const previousToken = useRef(fitToken);
  useEffect(() => {
    if (fitToken === previousToken.current) return;
    previousToken.current = fitToken;
    const map = mapRef.current;
    if (map) {
      fittedRef.current = withProgrammaticCamera(() => fitAll(map, busesRef.current, routesRef.current));
      overviewRef.current = true;
    }
  }, [fitToken]);

  // Only routes drawn as lines appear in the legend, so every swatch matches a line on the map.
  const legend = routes
    .filter((r) => r.stops.filter((s) => isValidPoint(s.lat, s.lng)).length >= 2)
    .map((r) => [r.routeCode, colors.get(r.routeCode) ?? '#111'] as const)
    .filter(([code], i, all) => all.findIndex(([c]) => c === code) === i);
  return (
    <>
      {demo && tileState === 'failed' && <p className="fleet-notice" role="status">Street layer unavailable. Stops and simulated vehicles remain visible.</p>}
      {!demo && tileState === 'failed' && (
        <p className="admin-notice admin-notice-warn fleet-notice" role="status">
          Map tiles could not load. Bus positions and stops are still shown, but the street background is missing.
        </p>
      )}
      {!hasMapData && (
        <p className="admin-notice fleet-notice" role="status">
          No route stops or accepted bus positions to show yet.
        </p>
      )}
      <div ref={panelRef} className={expanded ? 'fleet-map-wrap fleet-expanded' : 'fleet-map-wrap'}
        role={expanded ? 'dialog' : undefined} aria-modal={expanded || undefined} aria-label={expanded ? label : undefined}>
        {!demo && <div className="fleet-tools" role="group" aria-label="Map controls">
          <button type="button" onClick={() => setExpanded(!expanded)} aria-pressed={expanded}>
            {expanded ? 'Exit fullscreen' : 'Fullscreen'}
          </button>
          {expanded && <button type="button" onClick={() => {
            pause();
            onSelect(null);
            if (mapRef.current) withProgrammaticCamera(() => fitAll(mapRef.current!, buses, routes));
          }}>Fit fleet</button>}
          {selectedBus?.position && <>
            <button type="button" onClick={recenter}>Recenter {selectedBus.busCode}</button>
            {selectedBus.tripActive && selectedBus.tripId !== null &&
              <button type="button" aria-pressed={follow} onClick={() => {
                if (follow) pause();
                else if (onStartFollow) onStartFollow();
                else setLocalFollow(selectedBus.tripId);
              }}>{follow ? 'Stop following' : 'Follow'} {selectedBus.busCode}</button>}
          </>}
          {routeToFit && routeToFit.stops.length > 0 && <button type="button" onClick={() => {
            pause();
            const map = mapRef.current;
            if (map) withProgrammaticCamera(() => fitAll(map, selectedBus ? [selectedBus] : [], [routeToFit]));
          }}>Fit route {routeToFit.routeCode}</button>}
        </div>}
        <div ref={containerRef} className="fleet-map" role="region" aria-label={label} />
      </div>
      {legend.length > 0 && (
        <ul className="fleet-legend" aria-label="Route colours" tabIndex={0}>
          {legend.map(([code, color]) => (
            <li key={code}>
              <span className="fleet-legend-swatch" style={{ background: color }} aria-hidden="true" />
              Route {code}
            </li>
          ))}
        </ul>
      )}
      {legend.length > 0 && <p className="fleet-legend-note">{demo ? 'Simulated fleet · solid lines follow roads; dashed lines connect stops only.' : SCHEMATIC_NOTE}</p>}
    </>
  );
}

/**
 * Fits the view to every valid bus position and route stop. Returns true once a fit has happened, so the caller
 * does not refit on every GPS update. Not animated: a zoom still running when the page leaves the map fires after removal.
 */
function fitAll(map: L.Map, buses: BusLive[], routes: FleetRouteStops[]): boolean {
  const points = [
    ...buses.filter((b) => b.position).map((b) => ({ lat: b.position!.lat, lng: b.position!.lng })),
    ...routes.flatMap((r) => r.stops)
  ];
  return fitInitialView(map, points);
}
