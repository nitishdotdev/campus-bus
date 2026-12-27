import { demoRoadLegs } from '../demo/geography';
import { demoBusName } from '../demo/fixtures';
import { demoPin, installDemoMap, updateDemoPin } from '../demo/demoMap';
import { useIsDemo } from '../lib/rolePath';
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { busPointer, stylePointer, movePointer } from '../lib/busPointer';
import { pushDialog } from '../lib/dialogStack';
import { keepPressOffMap } from '../lib/markerPress';
import { chooseBusMarker, enableBusMarkerKeys } from '../lib/mapMarkerSelection';
import { STATUS_LABEL, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { ROUTE_COLORS, SCHEMATIC_NOTE, WORLD_VIEW, WORLD_ZOOM, escapeHtml, firstValidPoint, fitInitialView, isValidPoint, osmTileLayer, stopsSignature, type GeoPoint } from '../lib/mapGeometry';

export interface MapStop {
  position?: number;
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
  heading?: number | null;
  tracking?: { tripId: number; version: number };
}

/** Use only the authorized, accepted snapshot shared by the live route readers. */
export function confirmedMapBus(bus: BusLive | null, status: TrackingStatus): MapBus | null {
  if (!bus?.tripActive || bus.tripId === null || !bus.position || !isValidPoint(bus.position.lat, bus.position.lng)) return null;
  return {
    id: bus.busId, label: bus.busCode, lat: bus.position.lat, lng: bus.position.lng, status,
    heading: (bus.position.speedMps ?? 0) >= 1 ? bus.position.headingDeg : null,
    tracking: { tripId: bus.tripId, version: bus.version }
  };
}

export interface StopPinEditor {
  target: number;
  selected: number;
  focus?: GeoPoint;
  select: (index: number) => void;
  count: number;
  initial?: GeoPoint;
  place: (index: number, point: GeoPoint) => void;
}

export interface LiveMapOptions {
  /** Student route overlay. Progress comes from the active trip, never from marker animation. */
  boardingPosition?: number;
  nextPosition?: number;
  pinEditor?: StopPinEditor;
  /** Optional provider-computed route; never draw an incomplete provider response as road geometry. */
  roadGeometry?: readonly GeoPoint[];
  /** A draft with missing stops may display individual markers, but must not draw a line across that gap. */
  hideSchematic?: boolean;
  /** Bus currently chosen by the viewer; drawn with a selection outline. */
  selectedId?: number | null;
  /** Called with the bus id selected through a marker or its overlap picker. */
  onSelect?: (id: number) => void;
  /** Adds a "Recenter on selected bus" control. */
  recenterControl?: boolean;
  trackingControls?: boolean;
  /** Authenticated student/driver tracking only. Other maps and the demo keep their behavior. */
  operationalTracking?: boolean;
  /** Keep the driver route in view across rotations until the user takes control. */
  fitRouteOnResize?: boolean;
  /** Camera target may be a nonpersistent suggestion, not an active marker selection. */
  trackingTargetId?: number | null;
  /** Ephemeral, browser-only overlays. Never used for requests, tiles or camera bounds. */
  viewerPosition?: (GeoPoint & { accuracyM: number }) | null;
  nearbyBusId?: number | null;
  proximityRadiusM?: number;
}

/**
 * Leaflet map with OpenStreetMap tiles. Bus markers are created once and moved with
 * setLatLng, so zoom and pan are never reset and markers never duplicate.
 * The view is fitted to the route only once, on first load.
 */
export function LiveMap({ stops, buses, label, boardingPosition, nextPosition, selectedId = null, onSelect, recenterControl = false, trackingControls = false, operationalTracking = false, fitRouteOnResize = false, trackingTargetId, viewerPosition, nearbyBusId, proximityRadiusM, roadGeometry, hideSchematic = false, pinEditor }: { stops: MapStop[]; buses: MapBus[]; label: string } & LiveMapOptions) {
  const demo = useIsDemo();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const panel = wrapperRef.current;
    if (expanded && panel) return pushDialog({ backdrop: panel, panel, close: () => setExpanded(false) });
  }, [expanded]);
  const [follow, setFollow] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const stopLayerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<number, { marker: L.Marker; signature: string }>>(new Map());
  const fittedRef = useRef(false);
  const firstFocus = useRef<string | null>(null);
  const manualView = useRef(false);
  const operational = operationalTracking && !demo;
  const cameraBusId = operational ? trackingTargetId ?? selectedId : selectedId;
  const editor = useRef(pinEditor);
  editor.current = pinEditor;
  const pinCount = pinEditor?.count;
  const onSelectRef = useRef(onSelect);
  const busesRef = useRef(buses);
  const stopsRef = useRef(stops);
  const [tileState, setTileState] = useState<'ok' | 'failed'>('ok');
  onSelectRef.current = onSelect;
  busesRef.current = buses;
  stopsRef.current = stops;

  // Stops are redrawn only when their content changes, not whenever the parent passes a new array.
  const stopsKey = stopsSignature(stops) + ':' + stops.map((s) => s.position ?? '').join(',');
  const road = useMemo(() => {
    if (demo && pinCount === undefined) return demoRoadLegs(stopsRef.current)?.flat();
    return roadGeometry && roadGeometry.length > 1 &&
      roadGeometry.every((p) => isValidPoint(p.lat, p.lng)) ? roadGeometry : undefined;
    // Reuse geometry across unrelated telemetry renders; use the current stop content, not array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, pinCount, roadGeometry, stopsKey]);
  const focusPoint = pinEditor?.focus;
  const selectedPin = pinEditor?.selected;
  const hasMapData = useMemo(
    () => stops.some((s) => isValidPoint(s.lat, s.lng)) || buses.some((b) => isValidPoint(b.lat, b.lng)),
    [stops, buses]
  );

  const recenter = () => {
    const map = mapRef.current;
    const bus = busesRef.current.find((b) => b.id === cameraBusId);
    if (map && bus && isValidPoint(bus.lat, bus.lng)) {
      if (operational) manualView.current = true;
      if (map.getZoom() < 12) map.setView([bus.lat, bus.lng], 15, { animate: !operational });
      else if (operational) map.panTo([bus.lat, bus.lng], { animate: false });
      else map.panTo([bus.lat, bus.lng]);
    }
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const container = containerRef.current;
    const markers = markersRef.current;
    // Until a valid coordinate arrives, show a neutral regional overview rather than any campus position.
    const start = firstValidPoint([...stopsRef.current, ...busesRef.current]);
    const map = L.map(container, { scrollWheelZoom: true, zoomControl: true });
    const initial = editor.current?.initial;
    if (!start && initial && isValidPoint(initial.lat, initial.lng)) map.setView([initial.lat, initial.lng], 12);
    else if (start) map.setView([start.lat, start.lng], 15);
    else map.setView(WORLD_VIEW, WORLD_ZOOM);
    // Tile failures never hide the bus positions or stops; they only add a notice.
    if (demo) installDemoMap(map, () => setTileState('failed'));
    else osmTileLayer(setTileState).addTo(map);
    stopLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    fittedRef.current = false;
    firstFocus.current = null;
    manualView.current = false;
    const pauseFollow = () => {
      if (operational) manualView.current = true;
      setFollow(false);
    };
    map.on('dragstart', pauseFollow);
    map.on('dblclick', pauseFollow);
    const preserveTouch = (event: TouchEvent) => {
      if (event.touches.length >= 2) pauseFollow();
    };
    container.addEventListener('touchstart', preserveTouch, { passive: true });
    const preserveCamera = (event: Event) => {
      if (event.type === 'click' && !(event.target instanceof Element && event.target.closest('.leaflet-control-zoom'))) return;
      if (event instanceof KeyboardEvent && !['+', '-', '=', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      manualView.current = true;
      setFollow(false);
    };
    if (operational) {
      container.addEventListener('wheel', preserveCamera, { passive: true });
      container.addEventListener('click', preserveCamera);
      container.addEventListener('keydown', preserveCamera);
    }
    map.on('click', ({ latlng }: L.LeafletMouseEvent) => {
      const active = editor.current;
      if (active && active.target >= 0) active.place(active.target, latlng.wrap());
    });
    // Hidden, resized or re-laid-out containers (tabs, drawers, fullscreen) need Leaflet to re-measure.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      map.invalidateSize();
      if (fitRouteOnResize && !manualView.current && container.clientWidth && container.clientHeight) {
        fittedRef.current = fitInitialView(map, [...stopsRef.current, ...busesRef.current]);
      }
    });
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      container.removeEventListener('touchstart', preserveTouch);
      container.removeEventListener('wheel', preserveCamera);
      container.removeEventListener('click', preserveCamera);
      container.removeEventListener('keydown', preserveCamera);
      map.stop();
      map.remove();
      mapRef.current = null;
      stopLayerRef.current = null;
      markers.clear();
    };
  }, [demo, operational, fitRouteOnResize]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = stopLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const valid = stopsRef.current;
    if (!valid.some((s) => isValidPoint(s.lat, s.lng))) return;
    const latlngs = valid.filter((s) => isValidPoint(s.lat, s.lng)).map((s): [number, number] => [s.lat, s.lng]);
    if (road) {
      L.polyline(road.map((p): [number, number] => [p.lat, p.lng]), { className: 'map-route-road', color: ROUTE_COLORS[0], weight: 5, opacity: 0.9 }).addTo(layer);
    } else if (!hideSchematic && latlngs.length > 1) {
      // Schematic route: straight legs between stops, not road directions.
      L.polyline(latlngs, { className: 'map-route-schematic', color: '#111', weight: 5, dashArray: '10 8', opacity: 0.8 }).addTo(layer);
    }
    valid.forEach((s, i) => {
      if (!isValidPoint(s.lat, s.lng)) return;
      if (pinCount !== undefined) {
        const index = s.position ?? i;
        const kind = index === 0 ? 'start' : index === pinCount - 1 ? 'end' : 'via';
        const title = `${index + 1}. ${s.name}`;
        const icon = L.divIcon({
          className: 'route-pin route-pin-' + kind + (selectedPin === index ? ' is-selected' : ''),
          html: String(index + 1), iconSize: [44, 44], iconAnchor: [22, 22]
        });
        const pin = L.marker([s.lat, s.lng], { icon, title, draggable: true, autoPan: true, keyboard: true });
        keepPressOffMap(pin);
        pin.bindTooltip(escapeHtml(title), { direction: 'top' }).addTo(layer);
        pin.on('click', () => editor.current?.select(index));
        pin.on('dragend', () => editor.current?.place(index, pin.getLatLng().wrap()));
        return;
      }
      const position = s.position ?? i;
      const boarding = position === boardingPosition;
      const passed = nextPosition !== undefined && position < nextPosition;
      const next = position === nextPosition;
      const state = passed ? ' · Passed' : next ? ' · Next stop' : '';
      if (boarding) {
        L.circleMarker([s.lat, s.lng], { radius: 16, color: '#12120e', weight: 2, fillColor: '#85efc3', fillOpacity: 1, interactive: false }).addTo(layer);
      }
      L.circleMarker([s.lat, s.lng], { radius: next ? 10 : 7, color: '#111', weight: 3,
        fillColor: passed ? '#a2a2a2' : next ? '#ffdf00' : '#fffdf8', fillOpacity: 1 })
        .bindTooltip(`${position + 1}. ${escapeHtml(s.name)}${boarding ? ' · Your boarding stop' : ''}${state}`, { direction: 'top' })
        .addTo(layer);
    });
    if (!fittedRef.current && !(editor.current && valid.length === 1 && editor.current.selected >= 0)) {
      fittedRef.current = fitInitialView(map, [...valid, ...(road ?? []), ...busesRef.current]);
    } else if (valid.length) fittedRef.current = true;
    // Keyed on content: a new array with the same stops must not rebuild the layer or move the view.
  }, [stopsKey, road, hideSchematic, selectedPin, pinCount, boardingPosition, nextPosition]);

  // Fit an explicitly requested road preview once, never on the subsequent drag.
  useEffect(() => {
    if (road && editor.current && mapRef.current) {
      fitInitialView(mapRef.current, [...stopsRef.current, ...road]);
    }
  }, [road]);

  // A deliberate place choice moves the camera. Dragging and relabelling never do.
  useEffect(() => {
    if (focusPoint && isValidPoint(focusPoint.lat, focusPoint.lng)) {
      mapRef.current?.setView([focusPoint.lat, focusPoint.lng], 17, { animate: false });
    }
  }, [focusPoint]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<number>();
    for (const b of buses) {
      if (!isValidPoint(b.lat, b.lng)) continue;
      seen.add(b.id);
      const selected = b.id === selectedId;
      const pointer = operational && b.tracking !== undefined;
      const title = demo ? `${demoBusName(b.id, b.label) ?? 'Bus'} · ${b.label}, simulated ${b.status.toLowerCase()}`
        : `${b.label}, ${pointer ? STATUS_LABEL[b.status] : b.status}`;
      const signature = `${b.label}|${b.status}|${selected ? 1 : 0}|${b.heading ?? ""}`;
      const latlng: [number, number] = [b.lat, b.lng];
      const existing = markersRef.current.get(b.id);
      if (existing) {
        const previous = existing.marker.getLatLng();
        if (previous.lat !== b.lat || previous.lng !== b.lng) {
          if (demo || b.status !== 'LIVE') existing.marker.setLatLng(latlng);
          else movePointer(existing.marker, latlng, map);
        }
        if (existing.signature !== signature) {
          if (demo) updateDemoPin(existing.marker, selected, title);
          else stylePointer(existing.marker, b.label, b.status, selected, b.heading);
          existing.marker.setZIndexOffset(selected ? 1000 : 0);
          existing.signature = signature;
        }
      } else {
        const selectable = Boolean(onSelectRef.current);
        const marker = L.marker(latlng, { icon: demo ? demoPin(selected, title) : busPointer(b.label, b.status, selected, b.heading), zIndexOffset: selected ? 1000 : 0, keyboard: selectable, autoPanOnFocus: false, title });
        // A press on a bus must not move focus to the map container (see keepPressOffMap).
        keepPressOffMap(marker);
        const select = () => {
          if (!onSelectRef.current) return;
          const choices = busesRef.current.flatMap((candidate) => {
            const entry = markersRef.current.get(candidate.id);
            return entry ? [{ id: candidate.id, label: candidate.label, marker: entry.marker }] : [];
          });
          chooseBusMarker(map, { id: b.id, label: b.label, marker }, choices, (id) => {
            if (markersRef.current.has(id)) onSelectRef.current?.(id);
          });
        };
        marker.on('click', select);
        marker.addTo(map);
        if (selectable) enableBusMarkerKeys(marker, title, select);
        markersRef.current.set(b.id, { marker, signature });
      }
      if (pointer && b.tracking) {
        const element = markersRef.current.get(b.id)?.marker.getElement();
        if (element) {
          if (element.dataset.locationVersion === String(b.tracking.version) && element.dataset.tripId === String(b.tracking.tripId)) continue;
          element.dataset.busId = String(b.id);
          element.dataset.tripId = String(b.tracking.tripId);
          element.dataset.locationVersion = String(b.tracking.version);
        }
      }
    }
    for (const [id, entry] of markersRef.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    }
    if (!fittedRef.current) fittedRef.current = fitInitialView(map, [...stopsRef.current, ...busesRef.current]);
    if (operational) {
      const bus = buses.find(b => b.id === cameraBusId && b.tracking && seen.has(b.id));
      const key = bus?.tracking ? `${bus.id}:${bus.tracking.tripId}` : null;
      if (bus && key && firstFocus.current !== key) {
        firstFocus.current = key;
        const point: [number, number] = [bus.lat, bus.lng];
        // A stop-only fit can already have completed when the first accepted fix arrives.
        // Show its true location once; later telemetry never overrides the viewer's camera.
        if (!manualView.current && !map.getBounds().pad(-0.12).contains(point)) {
          map.panTo(point, { animate: false });
        }
      }
    }
  }, [buses, selectedId, demo, operational, cameraBusId]);

  // Never center on the viewer. Even implicit map fits could disclose the
  // student's neighbourhood via tile requests. Keep these layers out of stops.
  const nearby = nearbyBusId == null ? undefined : buses.find(bus => bus.id === nearbyBusId);
  const overlayLat = nearby ? nearby.lat : viewerPosition?.lat;
  const overlayLng = nearby ? nearby.lng : viewerPosition?.lng;
  const radius = nearby ? proximityRadiusM : viewerPosition?.accuracyM;
  const aroundBus = Boolean(nearby);
  const overlay = useRef<{ ring: L.Circle; dot?: L.Marker } | null>(null);
  const showOverlay = operational && overlayLat != null && overlayLng != null &&
    isValidPoint(overlayLat, overlayLng) && radius != null && Number.isFinite(radius) && radius >= 0;
  useEffect(() => {
    if (!showOverlay) return;
    return () => {
      overlay.current?.dot?.remove();
      overlay.current?.ring.remove();
      overlay.current = null;
    };
  }, [aroundBus, showOverlay]);

  useEffect(() => {
    const map = mapRef.current;
    if (!showOverlay || !map) return;
    const point: L.LatLngTuple = [overlayLat, overlayLng];
    if (overlay.current) {
      overlay.current.ring.setLatLng(point).setRadius(radius);
      overlay.current.dot?.setLatLng(point);
      return;
    }
    const ring = L.circle(point, {
      radius, color: aroundBus ? '#00604b' : '#154cc7', weight: 2, interactive: false,
      fillColor: aroundBus ? '#14d79e' : '#437fff', fillOpacity: aroundBus ? 0.24 : 0.10,
      dashArray: aroundBus ? undefined : '4 5'
    }).addTo(map);
    const dot = aroundBus ? undefined : L.marker(point, {
      icon: L.divIcon({ className: 'cb-viewer-dot', iconSize: [18, 18], iconAnchor: [9, 9] }),
      title: 'Your location on this device', keyboard: false, interactive: false, zIndexOffset: 500
    }).addTo(map);
    overlay.current = { ring, dot };
  }, [showOverlay, aroundBus, overlayLat, overlayLng, radius]);

  const selectedBus = buses.find((bus) => bus.id === cameraBusId);
  const followLat = selectedBus?.lat;
  const followLng = selectedBus?.lng;
  // Follow belongs to one selected trip. A later assignment or suggestion
  // must not silently inherit the previous driver's camera.
  const [followedTrip, setFollowedTrip] = useState<number>();
  const following = follow && Boolean(selectedBus) && (!operational || followedTrip === selectedBus?.tracking?.tripId);
  useEffect(() => {
    if (operational && follow && !following) setFollow(false);
  }, [operational, follow, following]);
  useEffect(() => {
    if (following && followLat !== undefined && followLng !== undefined && isValidPoint(followLat, followLng)) {
      const map = mapRef.current;
      if (!map) return;
      const target: L.LatLngTuple = [followLat, followLng];
      const smooth = operational && map.getBounds().contains(target) &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      map.panTo(target, { animate: smooth, duration: 0.32 });
    }
  }, [following, followLat, followLng, cameraBusId, operational]);

  useEffect(() => {
    if (!trackingControls) return;
    const syncFullscreen = () => {
      setFullscreen(document.fullscreenElement === wrapperRef.current);
      requestAnimationFrame(() => mapRef.current?.invalidateSize());
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, [trackingControls]);

  const [offline, setOffline] = useState(() => navigator.onLine === false);
  useEffect(() => {
    const refresh = () => setOffline(navigator.onLine === false);
    window.addEventListener('offline', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('offline', refresh);
      window.removeEventListener('online', refresh);
    };
  }, []);
  return (
    <>
      {demo && tileState === 'failed' && <p className="map-notice" role="status">Street layer unavailable. Stops and simulated vehicles remain visible.</p>}
      {!demo && (tileState === 'failed' || offline) && (
        <p className="alert alert-warn map-notice" role="status">
          {offline
            ? 'You are offline. Street map tiles need a connection.'
            : 'Map tiles could not load. Check the street background before relying on the map.'}
        </p>
      )}
      {!hasMapData && !pinEditor && (
        <p className="map-notice map-empty" role="status">
          No stops or accepted bus positions to show yet.
        </p>
      )}
      <div className={expanded ? 'live-map-wrap cb-expanded' : 'live-map-wrap'} ref={wrapperRef}
        role={expanded ? 'dialog' : undefined} aria-label={expanded ? label : undefined} aria-modal={expanded || undefined}>
        {pinEditor && <div className="admin-row-actions">
          <button type="button" className="admin-btn" disabled={!stops.length} onClick={() => {
            if (mapRef.current) fitInitialView(mapRef.current, [...stops, ...(road ?? [])]);
          }}>Fit route</button>
          <button type="button" className="admin-btn" disabled={!stops.some(s => s.position === selectedPin)} onClick={() => {
            const point = stops.find(s => s.position === selectedPin);
            if (point) mapRef.current?.setView([point.lat, point.lng], 17, { animate: false });
          }}>Center selected stop</button>
        </div>}
        {trackingControls && (
          <div className="live-map-options">
            <button type="button" onClick={() => {
              setFollow(false);
              if (fitRouteOnResize) manualView.current = false;
              else if (operational && selectedBus) manualView.current = true;
              if (mapRef.current) fitInitialView(mapRef.current, [...stops, ...(road ?? []), ...(operational ? [] : buses)]);
            }} disabled={operational ? !stops.some(s => isValidPoint(s.lat, s.lng)) && !road : !hasMapData}>Fit route</button>
            <button type="button" aria-pressed={operational ? following : follow} disabled={!selectedBus} onClick={() => {
              if (operational) manualView.current = true;
              setFollowedTrip(selectedBus?.tracking?.tripId);
              setFollow(!(operational ? following : follow));
            }}>Follow bus</button>
            {typeof document !== 'undefined' && (operational || document.fullscreenEnabled) && (
              <button type="button" onClick={async () => {
                setFullscreenError(false);
                try {
                  if (expanded) setExpanded(false);
                  else if (operational && !document.fullscreenEnabled) setExpanded(true);
                  else if (fullscreen) await document.exitFullscreen();
                  else await wrapperRef.current?.requestFullscreen();
                } catch {
                  if (operational && !fullscreen) setExpanded(true);
                  else setFullscreenError(true);
                }
              }}>{fullscreen || expanded ? 'Exit fullscreen' : 'Fullscreen'}</button>
            )}
            {fullscreenError && <span role="status">Fullscreen is unavailable.</span>}
          </div>
        )}
        <div ref={containerRef} className="live-map" role="region" aria-label={label} />
        {recenterControl && (
          <button type="button" className="live-map-recenter" onClick={recenter} disabled={cameraBusId === null || !buses.some((b) => b.id === cameraBusId && isValidPoint(b.lat, b.lng))}>
            <span aria-hidden="true">◎</span> Recenter on selected bus
          </button>
        )}
      </div>
      {(boardingPosition !== undefined || nextPosition !== undefined) && <div className="nb-map-key">
        {boardingPosition !== undefined && <span>Your boarding stop</span>}
        {nextPosition !== undefined && nextPosition < stops.length && <span className="next">Next stop</span>}
        {nextPosition !== undefined && nextPosition > 0 && <span className="passed">Passed</span>}
      </div>}
      {road ? <p className="map-legend">{demo ? 'Simulated journey · Ghaziabad road network, not turn-by-turn directions.' : 'Solid line: estimated road route through the selected stops.'}</p> :
        hideSchematic ? <p className="map-legend">Only stops with coordinates are marked. No connecting line is drawn for an incomplete route.</p> :
        stops.length > 1 && <p className="map-legend">{SCHEMATIC_NOTE}</p>}
    </>
  );
}
