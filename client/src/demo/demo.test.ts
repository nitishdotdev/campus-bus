import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentForecast } from '../lib/currentForecast';
import { api, ApiError, isDemoTransportActive, setDemoTransport } from '../lib/api';
import { handleDemoRequest } from './adapter';
import { DEMO_ROUTES } from './fixtures';
import { pointAlongRoute, demoBusStates, demoFixForTrip } from './simulator';
import { DEMO_SESSION_MS, currentWorkspace, endDemoWorkspace, ensureDemoWorkspace, isDemoExpired, startDemoWorkspace } from './store';

describe('demo transport isolation', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn(() => Promise.reject(new Error('network must not be used in the demo')));
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('window', { location: { pathname: '/demo/student' } });
    startDemoWorkspace(Date.now());
    setDemoTransport(handleDemoRequest);
  });

  afterEach(() => {
    setDemoTransport(null);
    endDemoWorkspace();
    vi.unstubAllGlobals();
  });

  it('answers dashboard calls without a network request', async () => {
    const config = await api<{ thresholds: { liveMaxAgeS: number } }>('GET', '/api/config');
    expect(config.thresholds.liveMaxAgeS).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails closed for any path the demo does not implement', async () => {
    await expect(api('GET', '/api/super-admin/overview')).rejects.toMatchObject({ code: 'DEMO_UNSUPPORTED', status: 404 });
    await expect(api('POST', '/api/auth/login', { email: 'a@b.c', password: 'x' })).rejects.toBeInstanceOf(ApiError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses requests after the session expires', async () => {
    const started = Date.now() - DEMO_SESSION_MS - 1_000;
    startDemoWorkspace(started);
    expect(isDemoExpired()).toBe(true);
    await expect(api('GET', '/api/routes')).rejects.toMatchObject({ code: 'DEMO_EXPIRED', status: 401 });
  });

  it('fails closed while a demo is mounted without a ready transport', async () => {
    setDemoTransport(null);
    expect(isDemoTransportActive()).toBe(true);
    await expect(api('GET', '/api/routes')).rejects.toMatchObject({ code: 'DEMO_UNAVAILABLE' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never sends the session probe to production from a demo route', async () => {
    await expect(api('GET', '/api/auth/me')).rejects.toMatchObject({ code: 'DEMO_UNSUPPORTED' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses normal auth outside demo even if transport cleanup is delayed', async () => {
    vi.stubGlobal('window', { location: { pathname: '/signin' } });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ user: null }), { status: 200 }));
    expect(isDemoTransportActive()).toBe(false);
    await expect(api('GET', '/api/auth/me')).resolves.toEqual({ user: null });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not silently restart an expired workspace when switching roles', () => {
    startDemoWorkspace(0);
    ensureDemoWorkspace(DEMO_SESSION_MS);
    expect(isDemoExpired(DEMO_SESSION_MS)).toBe(true);
    expect(currentWorkspace()).toBeNull();
    startDemoWorkspace(DEMO_SESSION_MS);
    expect(isDemoExpired(DEMO_SESSION_MS)).toBe(false);
  });
});

describe('demo requests validate input', () => {
  beforeEach(() => {
    startDemoWorkspace(Date.now());
  });

  afterEach(() => {
    endDemoWorkspace();
  });

  it('rejects an empty chat message', async () => {
    await expect(handleDemoRequest('POST', '/api/chat/101/messages', { message: '   ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('rejects a boarding stop that is not on the chosen route', async () => {
    const otherRouteStop = DEMO_ROUTES[1]!.stops[0]!.id;
    await expect(handleDemoRequest('PUT', '/api/boarding-preference', { routeId: DEMO_ROUTES[0]!.id, stopId: otherRouteStop }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('rejects a notification preference that is not a boolean', async () => {
    await expect(handleDemoRequest('PUT', '/api/notifications/preferences', { trips: 'yes', service: true, announcements: true, chat: false }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('does not let an unknown trip receive chat messages', async () => {
    await expect(handleDemoRequest('GET', '/api/chat/999/messages')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('shared College Admin demo workspace', () => {
  beforeEach(() => { startDemoWorkspace(); });
  afterEach(endDemoWorkspace);

  it('shows the same seeded trips in the fleet, trip log and reports without leaking them into driver history', async () => {
    const { buses } = await handleDemoRequest('GET', '/api/buses') as { buses: { tripId: number | null }[] };
    const activeIds = buses.flatMap(bus => bus.tripId === null ? [] : [bus.tripId]);
    const { items } = await handleDemoRequest('GET', '/api/admin/trips?status=active') as { items: { id: number }[] };
    expect(items.map(trip => trip.id).sort()).toEqual(activeIds.sort());
    await expect(handleDemoRequest('GET', '/api/admin/reports')).resolves.toMatchObject({
      trips: { active: activeIds.length }, fleet: { busesOnTripNow: activeIds.length }
    });
    await expect(handleDemoRequest('GET', '/api/driver/trips?status=active')).resolves.toMatchObject({ total: 0 });
  });

  it('retains distinct service dates for the same departure and clears only the selected date', async () => {
    const monday = '2027-01-04';
    const tuesday = '2027-01-05';
    const departure = '/api/admin/routes/2/service-notice';
    await handleDemoRequest('PUT', departure, { scheduleId: 3, date: monday, status: 'cancelled', note: 'Maintenance' });
    await handleDemoRequest('PUT', departure, { scheduleId: 3, date: tuesday, status: 'delayed', note: 'Late start' });
    const readNotices = () => handleDemoRequest('GET', '/api/service-notices') as Promise<{
      notices: Array<{ scheduleId: number; serviceDate: string; status: string }>;
    }>;
    const dates = async () => (await readNotices()).notices
      .filter(notice => notice.scheduleId === 3 && [monday, tuesday].includes(notice.serviceDate));
    expect(await dates()).toMatchObject([
      { serviceDate: monday, status: 'cancelled' },
      { serviceDate: tuesday, status: 'delayed' }
    ]);
    await handleDemoRequest('PUT', departure, { scheduleId: 3, date: monday, status: 'clear' });
    expect(await dates()).toMatchObject([{ serviceDate: tuesday, status: 'delayed' }]);
  });

  it('carries assignment acknowledgments into Admin and clears them on reassignment', async () => {
    const { acknowledgedAt } = await handleDemoRequest('POST', '/api/driver/assignments/1/acknowledge') as { acknowledgedAt: string };
    expect(acknowledgedAt).toBeTruthy();
    await expect(handleDemoRequest('GET', '/api/admin/assignments')).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: 1, acknowledgedAt })])
    });
    const ws = currentWorkspace()!;
    const { assignmentId } = await handleDemoRequest('POST', '/api/admin/assignments', {
      replacesAssignmentId: 1, driverId: ws.admin.visitorDriverId, busId: 5, routeId: DEMO_ROUTES[1]!.id
    }) as { assignmentId: number };
    await expect(handleDemoRequest('GET', '/api/driver/assignment')).resolves.toMatchObject({
      assignment: { id: assignmentId, acknowledgedAt: null, routeName: DEMO_ROUTES[1]!.name }
    });
    await expect(handleDemoRequest('GET', '/api/driver/notifications')).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ assignmentId, kind: 'assigned', assignmentActive: true }),
        expect.objectContaining({ assignmentId: 1, kind: 'revoked', assignmentActive: false })])
    });
    const trips = await handleDemoRequest('GET', '/api/driver/trips?status=ended') as { items: { routeName: string }[] };
    expect(trips.items.map(item => item.routeName)).toEqual([DEMO_ROUTES[0]!.name, DEMO_ROUTES[0]!.name]);
  });

  it('propagates driver start and admin revocation to all readers, then resets the full workspace', async () => {
    const { trip } = await handleDemoRequest('POST', '/api/driver/trips', { source: 'simulated' }) as { trip: { id: number; nextStopIndex: number } };
    const fleet = await handleDemoRequest('GET', '/api/buses') as { buses: { busId: number; nextStopIndex: number }[] };
    expect(fleet.buses.find(bus => bus.busId === 5)).toMatchObject({ tripId: trip.id, nextStopIndex: trip.nextStopIndex, tripActive: true });
    await expect(handleDemoRequest('GET', '/api/admin/trips?status=active')).resolves.toMatchObject({ total: 5 });
    await handleDemoRequest('PATCH', '/api/admin/assignments/1', { active: false });
    await expect(handleDemoRequest('GET', '/api/driver/assignment')).resolves.toMatchObject({ assignment: null, activeTrip: null });
    await expect(handleDemoRequest('GET', '/api/buses')).resolves.toMatchObject({
      buses: expect.arrayContaining([expect.objectContaining({ busId: 5, tripActive: false, position: null, forecast: null })])
    });
    await expect(handleDemoRequest('GET', '/api/admin/trips?status=active')).resolves.toMatchObject({ total: 4 });
    startDemoWorkspace();
    await expect(handleDemoRequest('GET', '/api/driver/assignment')).resolves.toMatchObject({ assignment: { id: 1 }, activeTrip: null });
    await expect(handleDemoRequest('GET', '/api/driver/trips?status=ended')).resolves.toMatchObject({ total: 2 });
  });

  it('previews roads only up to the requested destination and declines unknown demo locations', async () => {
    const stops = DEMO_ROUTES[0]!.stops.slice(0, 3).map(({ name, lat, lng }, position) => ({ name, lat, lng, position }));
    const preview = '/api/admin/route-builder/preview';
    const road = await handleDemoRequest('POST', preview, { stops }) as { geometry: { lat: number; lng: number }[] };
    expect(road.geometry.length).toBeGreaterThan(stops.length);
    expect(road.geometry[0]).toEqual({ lat: stops[0]!.lat, lng: stops[0]!.lng });
    expect(road.geometry.at(-1)).toEqual({ lat: stops[2]!.lat, lng: stops[2]!.lng });
    const away = { lat: stops[0]!.lat + 0.1, lng: stops[0]!.lng };
    await expect(handleDemoRequest('POST', preview, { stops: [{ ...stops[0], ...away }, stops[1]] }))
      .rejects.toMatchObject({ code: 'DEMO_ROAD_UNAVAILABLE' });
    await expect(handleDemoRequest('POST', '/api/admin/route-builder/reverse', away)).resolves.toEqual({ matches: [] });
    await expect(handleDemoRequest('POST', '/api/admin/route-builder/reverse', {
      lat: stops[0]!.lat, lng: stops[0]!.lng
    })).resolves.toMatchObject({ matches: [{ label: stops[0]!.name }] });
  });

  it('publishes and archives a demo announcement for Dashboard readers', async () => {
    const created = await handleDemoRequest('POST', '/api/admin/announcements', {
      title: 'Library stop notice', body: 'A simulated service notice.'
    }) as { announcement: { id: number } };
    const announcement = { id: created.announcement.id, title: 'Library stop notice' };
    await expect(handleDemoRequest('GET', '/api/announcements')).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining(announcement)])
    });
    await handleDemoRequest('DELETE', `/api/admin/announcements/${announcement.id}`);
    const visible = await handleDemoRequest('GET', '/api/announcements') as { items: { id: number }[] };
    expect(visible.items.map(row => row.id)).not.toContain(announcement.id);
  });

  it('does not destroy the Driver assignment when a replacement is refused', async () => {
    const original = await handleDemoRequest('GET', '/api/driver/assignment');
    await expect(handleDemoRequest('POST', '/api/admin/assignments', {
      replacesAssignmentId: 1, driverId: 1, busId: 5, routeId: DEMO_ROUTES[0]!.id
    })).rejects.toMatchObject({ code: 'DRIVER_ASSIGNED' });
    await expect(handleDemoRequest('GET', '/api/driver/assignment')).resolves.toEqual(original);
  });
});

describe('simulated GPS', () => {
  it('moves a bus along its route and keeps it on the loop', () => {
    const route = DEMO_ROUTES[0]!;
    const a = pointAlongRoute(route, 0);
    const b = pointAlongRoute(route, 400);
    expect(a.lat === b.lat && a.lng === b.lng).toBe(false);
    const lats = route.stops.map((stop) => stop.lat);
    const lngs = route.stops.map((stop) => stop.lng);
    for (const point of [a, b]) {
      expect(point.lat).toBeGreaterThanOrEqual(Math.min(...lats) - 1e-9);
      expect(point.lat).toBeLessThanOrEqual(Math.max(...lats) + 1e-9);
      expect(point.lng).toBeGreaterThanOrEqual(Math.min(...lngs) - 1e-9);
      expect(point.lng).toBeLessThanOrEqual(Math.max(...lngs) + 1e-9);
    }
  });

  it('ties forecast, stop dwell, departure and driver sender to one road timeline', () => {
    const now = 1_800_000_000_000;
    const ws = startDemoWorkspace(now);
    const busAt = (ms: number) => demoBusStates(ws, ms).find(bus => bus.busId === 1)!;
    const initial = busAt(now);
    const firstArrival = Date.parse(initial.forecast!.stops[0]!.arrivalAt);
    const later = busAt(now + 15_000);
    expect(later.position!.speedMps).toBeGreaterThan(0);
    expect(later.forecast!.stops[0]!.arrivalAt).toBe(initial.forecast!.stops[0]!.arrivalAt);
    expect(later.etaToNextStopS).toBe(initial.etaToNextStopS! - 15);
    expect(demoFixForTrip(ws, initial.tripId!, now + 15_000)).toEqual({
      lat: later.position!.lat, lng: later.position!.lng, speedMps: later.position!.speedMps
    });
    const stopped = busAt(firstArrival + 1_000);
    const stop = DEMO_ROUTES[0]!.stops[1]!;
    expect(stopped.position).toMatchObject({ lat: stop.lat, lng: stop.lng, speedMps: 0 });
    expect(stopped.etaToNextStopS).toBe(0);
    expect(stopped.nextStopIndex).toBe(1);
    const departed = busAt(firstArrival + 13_000);
    expect(departed.position!.speedMps).toBeGreaterThan(0);
    expect(departed.nextStopIndex).toBe(2);
    expect(departed.forecast!.stops[0]!.arrivalAt).toBe(initial.forecast!.stops[1]!.arrivalAt);
  });

  it('does not use a former road after stops are replaced or invent GPS for an unmapped trip', () => {
    const ws = startDemoWorkspace(0);
    expect(demoBusStates(ws, 5000, 1)[0]?.position).not.toBeNull();
    const route = ws.admin.routes.find(item => item.id === 1)!;
    route.stops = route.stops.map((stop, index) => index ? stop : { ...stop, lat: stop.lat + 0.001 });
    expect(demoBusStates(ws, 5100, 1)[0]).toMatchObject({
      source: 'simulated', tripActive: true, position: null, forecast: null, etaToNextStopS: null
    });
    expect(demoFixForTrip(ws, 101, 5100)).toBeNull();
  });

  it('never invents a position for a bus without a trip', () => {
    const now = Date.now();
    const idle = demoBusStates(startDemoWorkspace(now), now).filter((bus) => !bus.tripActive);
    expect(idle.length).toBeGreaterThan(0);
    for (const bus of idle) expect(bus.position).toBeNull();
  });

  it('increases the version of an active bus as time passes', () => {
    const started = 1_000_000;
    const ws = startDemoWorkspace(started);
    const early = demoBusStates(ws, started + 2_000, 1)[0];
    const later = demoBusStates(ws, started + 9_000, 1)[0];
    expect(later?.version).toBeGreaterThan(early!.version);
  });

  it('keeps low-confidence synthetic ETAs until their deadline', () => {
    const now = Date.now();
    const bus = demoBusStates(startDemoWorkspace(now), now).find(row => row.tripActive)!;
    const forecast = bus.forecast!;
    expect(forecast).toMatchObject({ confidence: 'low', method: 'ordered-stops' });
    expect(forecast.stops[0]?.position).toBe(bus.nextStopIndex);
    expect(currentForecast(bus, 'LIVE', now).etaToNextStopS).toBe(forecast.stops[0]?.etaS);
    expect(currentForecast(bus, 'LIVE', Date.parse(forecast.expiresAt)).forecast).toBeNull();
  });

  it('labels every active bus as simulated', () => {
    const now = Date.now();
    const active = demoBusStates(startDemoWorkspace(now), now).filter((bus) => bus.tripActive);
    expect(active.length).toBe(4);
    for (const bus of active) expect(bus.source).toBe('simulated');
  });
});
