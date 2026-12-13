import { haversineMeters, type BusLive, type BusPosition } from '@campusbus/shared';
import { DEMO_BUSES, DEMO_ROUTES, demoTripId, type DemoRouteFixture } from './fixtures';

// Simulated GPS for the demo. Positions are a pure function of the clock: no timers run per bus, and
// nothing is recomputed unless a caller asks. The output is labelled source "simulated" and is never
// read from a device, a real vehicle or the production database.

interface RouteGeometry {
  route: DemoRouteFixture;
  /** cumulative[i] is the distance in metres from stop 0 to stop i along the loop; the last value is the loop length. */
  cumulative: number[];
}

const geometryCache = new Map<number, RouteGeometry>();

function geometryFor(route: DemoRouteFixture): RouteGeometry {
  const cached = geometryCache.get(route.id);
  if (cached) return cached;
  const { stops } = route;
  const cumulative = [0];
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i];
    const b = stops[(i + 1) % stops.length];
    cumulative.push(cumulative[i] + haversineMeters(a, b));
  }
  const geometry = { route, cumulative };
  geometryCache.set(route.id, geometry);
  return geometry;
}

/** Point along the loop after `distance` metres, plus the next stop index and metres remaining to it. */
export function pointAlongRoute(route: DemoRouteFixture, distance: number): { lat: number; lng: number; nextIndex: number; metersToNext: number } {
  const { cumulative } = geometryFor(route);
  const total = cumulative[cumulative.length - 1];
  const s = ((distance % total) + total) % total;
  let i = 0;
  while (i < route.stops.length - 1 && cumulative[i + 1] <= s) i++;
  const a = route.stops[i];
  const b = route.stops[(i + 1) % route.stops.length];
  const span = cumulative[i + 1] - cumulative[i];
  const t = span === 0 ? 0 : (s - cumulative[i]) / span;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
    nextIndex: (i + 1) % route.stops.length,
    metersToNext: cumulative[i + 1] - s
  };
}

/** Speed varies smoothly around the bus's base speed; deterministic for a given elapsed time. */
function speedAt(baseSpeedMps: number, busId: number, elapsedS: number): number {
  return baseSpeedMps * (1 + 0.12 * Math.sin(elapsedS / 45 + busId));
}

/**
 * Live state for every demo bus, or only those on `routeId`. `startedAt` is the demo session start, so each
 * trip's progress and version are derived from the same clock. A bus without a trip has no position.
 */
export function demoBusStates(startedAt: number, nowMs: number, routeId?: number): BusLive[] {
  const serverTime = new Date(nowMs).toISOString();
  return DEMO_BUSES
    .filter((bus) => routeId === undefined || bus.routeId === routeId)
    .map((bus): BusLive => {
      const route = DEMO_ROUTES.find((candidate) => candidate.id === bus.routeId);
      if (!route) throw new Error(`Demo bus ${bus.code} references an unknown route.`);
      const base = {
        busId: bus.id,
        busCode: bus.code,
        busStatus: 'active' as const,
        capacity: bus.capacity,
        registrationNumber: bus.registrationNumber,
        driverName: bus.driverName,
        passengerCount: null,
        routeId: route.id,
        routeCode: route.code,
        serverTime
      };
      if (!bus.tripActive) {
        return {
          ...base,
          tripId: null,
          tripActive: false,
          source: null,
          nextStopIndex: 0,
          stopCount: route.stops.length,
          nextStopName: null,
          completed: false,
          forecast: null,
          etaToNextStopS: null,
          etaUncertaintyS: null,
          position: null,
          version: 1
        };
      }
      const elapsedS = Math.max(0, (nowMs - startedAt) / 1000);
      const speed = speedAt(bus.baseSpeedMps, bus.id, elapsedS);
      const distance = bus.baseSpeedMps * elapsedS;
      const point = pointAlongRoute(route, distance);
      const nowIso = new Date(nowMs).toISOString();
      const position: BusPosition = {
        lat: point.lat,
        lng: point.lng,
        accuracyM: 5,
        headingDeg: null,
        speedMps: Math.round(speed * 10) / 10,
        recordedAt: nowIso,
        receivedAt: nowIso
      };
      return {
        ...base,
        passengerCount: Math.round(bus.capacity * 0.4 + 6 * Math.sin(elapsedS / 60 + bus.id)),
        tripId: demoTripId(bus.id),
        tripActive: true,
        source: 'simulated',
        nextStopIndex: point.nextIndex,
        nextStopName: route.stops[point.nextIndex].name,
        completed: false,
        forecast: null,
        etaToNextStopS: Math.round(point.metersToNext / Math.max(speed, 1)),
        etaUncertaintyS: 30,
        position,
        // One increment per simulated second: a stale update can never overwrite a newer one.
        version: Math.floor(elapsedS) + 1
      };
    });
}
