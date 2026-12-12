import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createRouteRequest, previewRequest, placeQuery, RouteBuilderProvider } from '../src/services/routeBuilder.js';

const origins = { geocoderOrigin: 'https://geo.example.test', routerOrigin: 'https://roads.example.test' };
const stops = [{ position: 0, name: 'Test A', lat: 10, lng: 20 }, { position: 1, name: 'Test B', lat: 11, lng: 21 }];
const env = { NODE_ENV: 'test', DATABASE_URL: 'postgres://localhost/campusbus_test' };
const json = (value: unknown, status = 200) => Response.json(value, { status });
const withResponse = (response: Response) => new RouteBuilderProvider(origins, async () => response);
afterEach(() => { vi.useRealTimers(); });

describe('route builder validation and provider privacy', () => {
  it('disables both providers by default and never contacts a fallback', async () => {
    expect(loadConfig(env).routeBuilder).toEqual({ geocoderOrigin: undefined, routerOrigin: undefined });
    const fetcher = vi.fn();
    const provider = new RouteBuilderProvider(undefined, fetcher);
    await expect(provider.geocode('Test location')).rejects.toMatchObject({ status: 503, code: 'GEOCODER_NOT_CONFIGURED' });
    await expect(provider.preview(stops)).rejects.toMatchObject({ status: 503, code: 'ROUTER_NOT_CONFIGURED' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['http://external.test', 'https://auth@geo.example.test', 'https://example.test/prefix', 'https://geo.example.test/path/..',
    'https://geo.example.test?key=sensitive-fixture', 'https://geo.example.test/#here',
    'https://nominatim.openstreetmap.org', 'https://ROUTER.PROJECT-OSRM.ORG./'])('rejects unsafe or demo config %s', (origin) => {
    expect(() => loadConfig({ ...env, ROUTE_BUILDER_ROUTER_ORIGIN: origin })).toThrow(/ROUTE_BUILDER_ROUTER_ORIGIN/);
    expect(() => loadConfig({ ...env, ROUTE_BUILDER_ROUTER_ORIGIN: origin })).not.toThrow(/sensitive-fixture/);
  });
  it('permits an explicit HTTPS origin and loopback HTTP for local testing', () => {
    const config = loadConfig({ ...env, ROUTE_BUILDER_GEOCODER_ORIGIN: origins.geocoderOrigin, ROUTE_BUILDER_ROUTER_ORIGIN: 'http://127.0.0.1:8123/' });
    expect(config.routeBuilder).toEqual({ geocoderOrigin: origins.geocoderOrigin, routerOrigin: 'http://127.0.0.1:8123' });
  });

  it('accepts a legacy route or a named ordered route; rejects mixed shape, IDs, placeholder, duplicate or invalid stops', () => {
    expect(createRouteRequest.parse({ name: 'Legacy', code: 'RL' })).toEqual({ name: 'Legacy', code: 'RL' });
    expect(createRouteRequest.parse({ name: 'Builder', stops: [...stops].reverse() })).toEqual({ name: 'Builder', stops });
    expect(createRouteRequest.safeParse({ name: 'Mix', code: 'X', stops }).success).toBe(false);
    for (const bad of [
      [{ ...stops[0], id: 42 }, stops[1]], [stops[0]], [{ ...stops[0], lat: 0, lng: 0 }, stops[1]],
      [stops[0], { ...stops[1], position: 0 }], [stops[0], { ...stops[1], position: 2 }],
      [stops[0], { ...stops[1], lat: 10, lng: 20 }], [stops[0], { ...stops[1], lng: 181 }]
    ]) expect(previewRequest.safeParse({ stops: bad }).success).toBe(false);
    expect(placeQuery.safeParse({ query: 'x'.repeat(161) }).success).toBe(false);
  });

  it('encodes only the search term, limits results and returns just label and coordinates', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json([{ display_name: 'Fixture A', lat: '10.5', lon: '-20', unused: 'discard' }]));
    const query = 'Fixture & place #1';
    await expect(new RouteBuilderProvider(origins, fetcher).geocode(query)).resolves.toEqual({ matches: [{ label: 'Fixture A', lat: 10.5, lng: -20 }] });
    const [raw, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(raw));
    expect([url.origin, url.pathname, Object.fromEntries(url.searchParams)]).toEqual(
      [origins.geocoderOrigin, '/search', { q: query, format: 'jsonv2', limit: '5' }]);
    expect(init).toMatchObject({ redirect: 'error', headers: { accept: 'application/json' } });
    await expect(withResponse(json([])).geocode(query)).resolves.toEqual({ matches: [] });
  });

  it('uses stop order, not array order; forwards only coordinates and returns real intermediate geometry and metrics', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ code: 'Ok', routes: [{
      distance: 1500.5, duration: 250, geometry: { type: 'LineString', coordinates: [[20,10],[20.75,10.05],[21,11]] }
    }] }));
    const sorted = previewRequest.parse({ stops: [...stops].reverse() }).stops;
    await expect(new RouteBuilderProvider(origins, fetcher).preview(sorted)).resolves.toEqual({
      distanceM: 1500.5, durationS: 250, geometry: [{ lat: 10, lng: 20 }, { lat: 10.05, lng: 20.75 }, { lat: 11, lng: 21 }]
    });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.origin).toBe(origins.routerOrigin);
    expect(url.pathname).toBe('/route/v1/driving/20.000000,10.000000;21.000000,11.000000');
    expect(Object.fromEntries(url.searchParams)).toEqual({ overview: 'full', geometries: 'geojson', steps: 'false' });
  });

  it.each([200,400])('reports real upstream no-road at HTTP %i, never a fabricated straight line', async (status) => {
    await expect(withResponse(json({ code: 'NoSegment' }, status)).preview(stops)).rejects.toMatchObject({ status: 422, code: 'NO_ROAD_ROUTE' });
  });

  it('distinguishes busy, malformed, oversized, invalid geometry and invalid coordinates from empty results', async () => {
    await expect(withResponse(json({}, 429)).geocode('Test')).rejects.toMatchObject({ status: 503 });
    for (const response of [json({}, 400), json([{ display_name: 'Test', lon: ' ', lat: '10' }]),
      json([{ display_name: 'Test', lon: '-200', lat: '10' }]), new Response('bad json', { headers: { 'content-type':'application/json' } }),
      new Response(' '.repeat(1_048_577), { headers: { 'content-type':'application/json' } }),
      new Response('[]', { headers: { 'content-type':'application/json', 'content-length':'99999999' } })]) {
      await expect(withResponse(response).geocode('Test')).rejects.toMatchObject({ status: 502 });
    }
    await expect(withResponse(json({ code: 'Ok', routes: [{ distance: 10, duration: 2,
      geometry: { type: 'LineString', coordinates: [[0,0],[0,91]] } }] })).preview(stops)).rejects.toMatchObject({ status: 502 });
  });

  it('aborts timed-out requests, enforces an in-flight cap and releases the budget afterwards', async () => {
    vi.useFakeTimers();
    const hanging: typeof fetch = (_url, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const fetcher = vi.fn(hanging);
    const provider = new RouteBuilderProvider(origins, fetcher);
    const first = Promise.all(Array.from({ length: 8 }, () => expect(provider.geocode('Test')).rejects.toMatchObject({ status: 504 })));
    await expect(provider.geocode('Overflow')).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(6001);
    await first;
    fetcher.mockResolvedValueOnce(json([]));
    await expect(provider.geocode('Retry')).resolves.toEqual({ matches: [] });
  });
});
