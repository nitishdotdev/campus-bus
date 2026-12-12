import { isValidPoint } from './mapGeometry';

export interface PositionedStop {
  id?: number;
  position: number;
  name: string;
  lat: number;
  lng: number;
}

/** One stop as typed. Coordinates stay text until they are checked, so a blank field is never sent as 0. */
export interface StopDraft {
  id?: number;
  name: string;
  lat: string;
  lng: string;
}

type StopCheck = { ok: true; stops: PositionedStop[] } | { ok: false; message: string };

/** Parses a typed coordinate. Blank, non-numeric or out-of-range input is null. */
export function parseCoord(raw: string, min: number, max: number): number | null {
  const t = raw.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export function checkStops(drafts: StopDraft[], requireDistinct = false): StopCheck {
  if (drafts.length < 2) return { ok: false, message: 'A route needs at least two stops.' };
  if (drafts.length > 200) return { ok: false, message: 'A route can have at most 200 stops.' };
  const stops: PositionedStop[] = [];
  for (let i = 0; i < drafts.length; i += 1) {
    const s = drafts[i]!;
    const name = s.name.trim();
    if (!name) return { ok: false, message: `Stop ${i + 1} needs a name.` };
    const lat = parseCoord(s.lat, -90, 90);
    if (lat === null) return { ok: false, message: `Stop ${i + 1} needs a latitude from -90 to 90.` };
    const lng = parseCoord(s.lng, -180, 180);
    if (lng === null) return { ok: false, message: `Stop ${i + 1} needs a longitude from -180 to 180.` };
    if (!isValidPoint(lat, lng)) return { ok: false, message: `Stop ${i + 1} needs verified coordinates, not (0, 0).` };
    stops.push({ ...(s.id == null ? {} : { id: s.id }), position: i, name, lat, lng });
  }
  if (requireDistinct && new Set(stops.map((s) => `${s.lat},${s.lng}`)).size < 2) {
    return { ok: false, message: 'Choose at least two distinct stop locations.' };
  }
  return { ok: true, stops };
}
