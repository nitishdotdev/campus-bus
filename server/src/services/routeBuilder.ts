import { z } from 'zod';
import type { Config } from '../config.js';
import { fail, HttpError, trimmed } from '../lib/http.js';
import { newStops } from './transportAdmin.js';

export const placeQuery = z.strictObject({ query: trimmed(2, 160) });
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
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('application/json') ||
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

  async geocode(query: string) {
    if (!this.origins?.geocoderOrigin)
      throw fail(503, 'GEOCODER_NOT_CONFIGURED', 'Place search is not configured. Enter coordinates manually.');
    const url = new URL('/search', this.origins.geocoderOrigin);
    url.search = new URLSearchParams({ format: 'jsonv2', limit: '5', q: query }).toString();
    const parsed = places.safeParse(await this.request(url));
    if (!parsed.success) throw badProvider();
    return { matches: parsed.data.map((p) => ({ label: p.display_name, lat: p.lat, lng: p.lon })) };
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
