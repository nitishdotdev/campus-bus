import { z } from 'zod';
import type { Config } from '../config.js';
import { fail, HttpError, trimmed } from '../lib/http.js';
import { newStops } from './transportAdmin.js';

const orderedStops = newStops.superRefine((stops, ctx) => {
  const order = stops.map((s) => s.position).sort((a, b) => a - b);
  if (!order.every((p, i) => p === i))
    ctx.addIssue({ code: 'custom', message: 'Stop positions must be unique and contiguous, starting at zero.' });
  for (const [i, s] of stops.entries()) {
    if (s.lat === 0 && s.lng === 0)
      ctx.addIssue({ code: 'custom', path: [i], message: 'Choose actual stop coordinates, not (0, 0).' });
  }
  if (new Set(stops.map((s) => `${s.lat},${s.lng}`)).size < 2)
    ctx.addIssue({ code: 'custom', message: 'Choose at least two distinct stop locations.' });
}).transform((stops) => [...stops].sort((a, b) => a.position - b.position));

export const previewRequest = z.strictObject({ stops: orderedStops });
export const createRouteRequest = z.union([
  z.strictObject({ code: trimmed(1, 30), name: trimmed(1, 120) }),
  z.strictObject({ name: trimmed(1, 120), stops: orderedStops })
]);

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const pair = z.tuple([longitude, latitude]);
export const reverseQuery = z.strictObject({ lat: latitude, lng: longitude })
  .refine(p => p.lat !== 0 || p.lng !== 0, 'Choose actual stop coordinates.');
type Point = z.infer<typeof reverseQuery>;
type Result = { matches: (Point & { label: string })[] };
export const placeQuery = z.strictObject({ query: trimmed(2, 160), near: reverseQuery.optional() });

const field = z.string().trim().max(512).nullish();
const photonResponse = z.object({
  features: z.array(z.object({
    geometry: z.object({ type: z.literal('Point'), coordinates: pair }),
    properties: z.object({
      name: field, housenumber: field, street: field, district: field,
      city: field, state: field, postcode: field, country: field
    })
  })).max(5)
});

const decimal = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);
const places = z.array(z.object({
  display_name: z.string().trim().min(1).max(512),
  lat: decimal.pipe(latitude), lon: decimal.pipe(longitude)
})).max(5);
const road = z.object({
  code: z.literal('Ok'),
  routes: z.array(z.object({
    geometry: z.object({ type: z.literal('LineString'), coordinates: z.array(pair).min(2).max(20000) }),
    distance: z.number().nonnegative(), duration: z.number().nonnegative()
  })).length(1)
});
const noRoad = z.object({ code: z.enum(['NoRoute', 'NoSegment']) });

const badProvider = () => fail(502, 'ROUTE_PROVIDER_ERROR', 'The map provider returned an unusable response. Please try again.');
const TIMEOUT_MS = 6_000;
const MAX_BYTES = 1_048_576;

// Limit both declared and actual (decompressed) bytes; never log the URL, address or coordinates.
async function readJson(response: Response): Promise<unknown> {
  if (!response.body || !/^application\/(?:geo\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) throw badProvider();
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw badProvider();
      parts.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(parts, size).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class RouteBuilderProvider {
  private active = 0;
  constructor(private readonly origins: Config['routeBuilder'], private readonly fetcher: typeof fetch = fetch) {}

  private async request(url: URL, isRouting = false): Promise<unknown> {
    if (this.active >= 8) throw fail(503, 'ROUTE_PROVIDER_BUSY', 'The map provider is busy. Please retry shortly.');
    this.active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response: Response | undefined;
    try {
      response = await this.fetcher(url, { redirect: 'error', signal: controller.signal, headers: { accept: 'application/json' } });
      if (response.status === 429 || response.status === 503)
        throw fail(503, 'ROUTE_PROVIDER_BUSY', 'The map provider is temporarily unavailable.');
      // OSRM-compatible providers may use either 200 or 400 for NoRoute / NoSegment.
      if (!response.ok && !(isRouting && response.status === 400)) throw badProvider();
      const data = await readJson(response);
      if (isRouting && noRoad.safeParse(data).success)
        throw fail(422, 'NO_ROAD_ROUTE', 'No driving route was found through these stops. Adjust the stop locations.');
      if (!response.ok) throw badProvider();
      return data;
    } catch (err) {
      if (controller.signal.aborted) throw fail(504, 'ROUTE_PROVIDER_TIMEOUT', 'The map provider timed out. Please retry.');
      if (err instanceof HttpError) throw err;
      throw badProvider();
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => undefined);
      this.active--;
    }
  }

  capabilities() {
    const autocomplete = Boolean(this.origins?.photonOrigin);
    const geocode = autocomplete || Boolean(this.origins?.geocoderOrigin);
    return { autocomplete, geocode, reverse: geocode, routing: Boolean(this.origins?.routerOrigin) };
  }

  async geocode(query: string, near?: Point, collegeId?: number) {
    return this.lookup(collegeId, query, near);
  }

  async reverse(point: Point, collegeId: number) {
    return this.lookup(collegeId, undefined, point);
  }

  // Only validated results are cached. Scope by tenant, retain no raw upstream payload.
  private readonly cache = new Map<string, { expires: number; result: Result }>();

  private async lookup(collegeId: number | undefined, query?: string, point?: Point): Promise<Result> {
    const photon = this.origins?.photonOrigin;
    const origin = photon || this.origins?.geocoderOrigin;
    if (!origin) throw fail(503, 'GEOCODER_NOT_CONFIGURED', 'Place search is not configured. Pin the stop on the map.');
    const url = new URL(query ? (photon ? '/api/' : '/search') : '/reverse', origin);
    if (!photon) url.searchParams.set('format', 'jsonv2');
    if (query) {
      url.searchParams.set('limit', '5');
      url.searchParams.set('q', query);
    } else if (photon) url.searchParams.set('limit', '1');
    if (point && (photon || !query)) {
      url.searchParams.set('lat', String(point.lat));
      url.searchParams.set('lon', String(point.lng));
    }

    const key = JSON.stringify([collegeId, url.pathname, url.search]);
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.result;

    const raw = await this.request(url);
    let matches: Result['matches'];
    if (photon) {
      const parsed = photonResponse.safeParse(raw);
      if (!parsed.success) throw badProvider();
      matches = parsed.data.features.map(({ geometry, properties: p }) => {
        const [lng, lat] = geometry.coordinates;
        const street = [p.housenumber, p.street].filter(Boolean).join(' ');
        const label = [...new Set([p.name, street, p.district, p.city, p.state, p.postcode, p.country].filter(Boolean))]
          .join(', ').slice(0, 512);
        return { label, lat, lng };
      });
    } else {
      const parsed = places.safeParse(query ? raw : [raw]);
      if (!parsed.success) throw badProvider();
      matches = parsed.data.map(p => ({ label: p.display_name, lat: p.lat, lng: p.lon }));
    }
    const result = { matches: matches.filter(p => p.label && (p.lat !== 0 || p.lng !== 0)) };
    if (collegeId !== undefined) {
      const now = Date.now();
      for (const [id, entry] of this.cache) if (entry.expires <= now) this.cache.delete(id);
      if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { expires: now + 60_000, result });
    }
    return result;
  }

  async preview(stops: z.infer<typeof orderedStops>) {
    if (!this.origins?.routerOrigin)
      throw fail(503, 'ROUTER_NOT_CONFIGURED', 'Road previews are not configured. No driving route is available.');
    const points = stops.map((s) => `${s.lng.toFixed(6)},${s.lat.toFixed(6)}`).join(';');
    const url = new URL(`/route/v1/driving/${points}`, this.origins.routerOrigin);
    url.search = 'overview=full&geometries=geojson&steps=false';
    const parsed = road.safeParse(await this.request(url, true));
    if (!parsed.success) throw badProvider();
    const r = parsed.data.routes[0]!;
    return { geometry: r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })), distanceM: r.distance, durationS: r.duration };
  }
}
