import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createRouteRequest, previewRequest, placeQuery, reverseQuery, RouteBuilderProvider } from '../src/services/routeBuilder.js';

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

  it('limits cumulative decoded bytes, accepts exactly 1 MiB and retries an oversized lookup', async () => {
    // Both bodies are valid JSON and each chunk fits; only the combined byte count differs.
    const streamed = (extra: number) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(524_288).fill(32));
        controller.enqueue(new Uint8Array(524_286 + extra).fill(32));
        controller.enqueue(new TextEncoder().encode('[]'));
        controller.close();
      }
    }), { headers: { 'content-type': 'application/json' } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(streamed(1)).mockResolvedValueOnce(streamed(0));
    const provider = new RouteBuilderProvider(origins, fetcher);
    await expect(provider.geocode('Gate', undefined, 7)).rejects.toMatchObject({ status: 502, code: 'ROUTE_PROVIDER_ERROR' });
    await expect(provider.geocode('Gate', undefined, 7)).resolves.toEqual({ matches: [] });
    await expect(provider.geocode('Gate', undefined, 7)).resolves.toEqual({ matches: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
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

describe('authorized map provider modes', () => {
  const photonOrigin = 'https://places.example.test';
  const point = { lat: 28.61, lng: 77.23 };
  const feature = { geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
    properties: { name: 'Test gate', city: 'Test city', country: 'India', private: 'omit' } };

  it('keeps autocomplete opt-in and rejects public demos and malformed coordinates', () => {
    expect(new RouteBuilderProvider(origins).capabilities()).toEqual({
      geocode: true, autocomplete: false, routing: true, reverse: true
    });
    expect(new RouteBuilderProvider(undefined).capabilities()).toEqual({
      geocode: false, autocomplete: false, routing: false, reverse: false
    });
    expect(() => loadConfig({ ...env, ROUTE_BUILDER_PHOTON_ORIGIN: 'https://photon.komoot.io' }))
      .toThrow(/ROUTE_BUILDER_PHOTON_ORIGIN/);
    for (const bad of [{ ...point, lat: 91 }, { ...point, collegeId: 99 }, { lat: 0, lng: 0 }]) {
      expect(reverseQuery.safeParse(bad).success).toBe(false);
      expect(placeQuery.safeParse({ query: 'gate', near: bad }).success).toBe(false);
    }
  });

  it('uses optional near hints and caches successful responses only within one college', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ features: [feature] }));
    const provider = new RouteBuilderProvider(loadConfig({ ...env, ROUTE_BUILDER_PHOTON_ORIGIN: photonOrigin }).routeBuilder, fetcher);
    expect(provider.capabilities().autocomplete).toBe(true);
    const result = { matches: [{ label: 'Test gate, Test city, India', ...point }] };
    await expect(provider.geocode('gate', point, 1)).resolves.toEqual(result);
    await expect(provider.geocode('gate', point, 1)).resolves.toEqual(result);
    await expect(provider.geocode('gate', point, 2)).resolves.toEqual(result);
    await expect(provider.reverse(point, 1)).resolves.toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const urls = fetcher.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls[0]!.pathname).toBe('/api/');
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ q: 'gate', lat: '28.61', lon: '77.23', limit: '5' });
    expect(urls[2]!.pathname).toBe('/reverse');
    expect(urls[2]!.searchParams.has('q')).toBe(false);
  });

  it('handles Nominatim reverse and retries malformed Photon geometry without caching it', async () => {
    await expect(withResponse(json({ display_name: 'Park', lat: '10', lon: '20' })).reverse(point, 7))
      .resolves.toEqual({ matches: [{ label: 'Park', lat: 10, lng: 20 }] });
    const fetcher = vi.fn<typeof fetch>(async () => json({ features: [] }));
    fetcher.mockResolvedValueOnce(json({ features: [{ ...feature, geometry: { type: 'Point', coordinates: [0, 99] } }] }));
    const provider = new RouteBuilderProvider({ photonOrigin }, fetcher);
    await expect(provider.reverse(point, 7)).rejects.toMatchObject({ status: 502 });
    await expect(provider.reverse(point, 7)).resolves.toEqual({ matches: [] });
  });
});

describe('Geoapify Free adapter', () => {
  it('keeps the key on the fixed origin and translates search, reverse and ordered driving legs', async () => {
    const calls: URL[] = [];
    const provider = new RouteBuilderProvider(loadConfig({ ...env, GEOAPIFY_API_KEY: 'fixture' }).routeBuilder, async input => {
      const url = new URL(String(input));
      calls.push(url);
      expect(url.origin).toBe('https://api.geoapify.com');
      expect(url.searchParams.get('apiKey')).toBe('fixture');
      if (url.pathname === '/v1/routing') return json({ features: [{
        properties: { distance: 234, time: 60 },
        geometry: { type: 'MultiLineString', coordinates: [[[20,10],[20.5,10.5]], [[20.5,10.5],[21,11]]] }
      }] });
      return json({ results: [{ formatted: 'North Gate, Example City', lat: 10, lon: 20 }] });
    });
    expect(provider.capabilities()).toMatchObject({ geocode:true, reverse:true, routing:true, geoapify:true });
    const result = await provider.geocode('Gate & Park', undefined, 1);
    expect(result.matches).toEqual([{ label:'North Gate, Example City', lat:10, lng:20 }]);
    await provider.geocode('Gate & Park', undefined, 1);
    await provider.reverse({ lat:10, lng:20 }, 1);
    const itinerary = [stops[0]!, {position:1, name:'Via', lat:10.5, lng:20.5}, {...stops[1]!, position:2}];
    const road = await provider.preview(itinerary);
    expect(road).toMatchObject({distanceM:234, durationS:60});
    expect(road.geometry.at(-1)).toEqual({lat:11,lng:21});
    expect(calls.map(u => u.pathname)).toEqual(['/v1/geocode/search','/v1/geocode/reverse','/v1/routing']);
    expect(calls[0]!.searchParams.get('text')).toBe('Gate & Park');
    expect(calls[1]!.searchParams.get('lon')).toBe('20');
    expect(calls[2]!.searchParams.get('waypoints')).toBe('10.000000,20.000000|10.500000,20.500000|11.000000,21.000000');
    expect(calls[2]!.searchParams.get('mode')).toBe('drive');
  });

  it('rejects invalid road legs and never passes a key to custom services', async () => {
    const provider = new RouteBuilderProvider({geoapifyKey:'fixture'}, async () => json({features:[]}));
    await expect(provider.preview(stops)).rejects.toMatchObject({status:502});
    const custom = new RouteBuilderProvider({...origins, geoapifyKey:'fixture'}, async input => {
      expect(String(input)).not.toContain('fixture');
      return json([]);
    });
    await expect(custom.geocode('Gate')).resolves.toEqual({matches:[]});
  });
});
