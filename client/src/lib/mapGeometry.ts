import L from 'leaflet';
import { mapTileKey } from './mapTileKey';

export const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/** Whole-region overview used before any valid coordinate exists. It is deliberately not a campus location. */
export const WORLD_VIEW: [number, number] = [20, 0];
export const WORLD_ZOOM = 2;

/** Shown beside every schematic route so nobody reads straight legs as road directions. */
export const SCHEMATIC_NOTE = 'Route lines join stops in order. They are schematic straight legs, not road directions.';

export interface GeoPoint {
  lat: number;
  lng: number;
}

/**
 * A coordinate may be drawn only if it is a finite latitude and longitude and is not the (0, 0) placeholder.
 * Buses without an accepted fix never reach the map; this check protects stops and bounds as well.
 */
export function isValidPoint(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(lat === 0 && lng === 0);
}

/** Escapes HTML special characters before interpolating labels into Leaflet tooltips or popups. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Content signature for a stop list, so layers are rebuilt only when the stops actually change. */
export function stopsSignature(stops: readonly { name: string; lat: number; lng: number }[]): string {
  return stops.map((s) => `${s.lat},${s.lng},${s.name}`).join('|');
}

/** Distinct, colour-blind-aware route colours. Routes are labelled by code as well, so colour is never the only cue. */
export const ROUTE_COLORS = ['#1d4ed8', '#b91c1c', '#15803d', '#7e22ce', '#c2410c', '#0e7490', '#a16207', '#be185d'] as const;

/**
 * Assigns each route code a colour by its position in the sorted code list. The same set of routes
 * always gets the same colours, and up to ROUTE_COLORS.length routes never share one.
 */
export function routeColorMap(routeCodes: readonly string[]): Map<string, string> {
  const sorted = [...new Set(routeCodes)].sort((a, b) => a.localeCompare(b));
  return new Map(sorted.map((code, i) => [code, ROUTE_COLORS[i % ROUTE_COLORS.length]!]));
}

// Only raster image requests cross this boundary. No SDK, user IDs, stops or GPS payloads.
export function geoapifyTiles(): L.TileLayer | null {
  if (!mapTileKey) return null;
  return L.tileLayer('https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=' + encodeURIComponent(mapTileKey), {
    maxZoom: 19,
    referrerPolicy: 'origin',
    updateWhenIdle: true,
    attribution: 'Powered by <a href="https://www.geoapify.com/">Geoapify</a> · <a href="https://openmaptiles.org/">© OpenMapTiles</a>'
  });
}

/**
 * Shared OpenStreetMap raster source. Requests use the browser's HTTP cache.
 * OpenStreetMap tile layer. The document sends Referrer-Policy: no-referrer (client/vercel.json), which
 * strips the Referer from tile requests; OSM's tile usage policy needs one. This referrerPolicy applies only
 * to the tile image elements, so the document-wide header and its other protections stay as they are.
 */
export function openStreetMapTiles(options: Pick<L.TileLayerOptions, 'updateWhenIdle'> = {}): L.TileLayer {
  return L.tileLayer(OSM_TILE_URL, {
    ...options,
    maxZoom: 19,
    referrerPolicy: 'strict-origin-when-cross-origin'
  });
}

export function osmTileLayer(onState: (state: 'ok' | 'failed') => void): L.TileLayer {
  const tiles = geoapifyTiles() ?? openStreetMapTiles();
  tiles.options.attribution = [tiles.options.attribution,
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  ].filter(Boolean).join(' · ');
  // Leaflet emits 'load' after a batch even when some images fail.
  let failed = false;
  return tiles
    .on('loading', () => { failed = false; })
    .on('tileerror', () => { failed = true; onState('failed'); })
    .on('load', () => { if (!failed) onState('ok'); });
}

/** The first coordinate that may be drawn, used to start the view from real data rather than a fixed place. */
export function firstValidPoint(points: readonly GeoPoint[]): GeoPoint | null {
  return points.find((p) => isValidPoint(p.lat, p.lng)) ?? null;
}

/**
 * Fits the view once to the first valid data (stops and accepted bus positions). Returns false when there is
 * no valid point, in which case the map keeps its world overview and the caller shows an empty state.
 */
export function fitInitialView(map: L.Map, points: readonly GeoPoint[]): boolean {
  const valid = points.filter((p) => isValidPoint(p.lat, p.lng)).map((p): [number, number] => [p.lat, p.lng]);
  if (valid.length === 0) return false;
  if (valid.length === 1) {
    map.setView(valid[0]!, 15, { animate: false });
  } else {
    map.fitBounds(L.latLngBounds(valid), { padding: [36, 36], maxZoom: 16, animate: false });
  }
  return true;
}
