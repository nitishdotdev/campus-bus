import type { TileLayerOptions } from 'leaflet';

// OSM requires an identifying browser Referer. Only its HTTPS tile images opt in,
// and strict-origin sends the site origin, never a dashboard path or query string.
// The document retains no-referrer for other requests.
export const OPEN_STREET_MAP_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OPEN_STREET_MAP_TILE_OPTIONS = {
  maxZoom: 19,
  referrerPolicy: 'strict-origin',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
} satisfies TileLayerOptions;
