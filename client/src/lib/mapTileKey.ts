// A publishable, origin-restricted browser key only. Never use a server credential here.
const key: unknown = import.meta.env.VITE_GEOAPIFY_MAP_KEY;
export const mapTileKey = typeof key === 'string' ? key.trim() : '';
