import { haversineMeters, type BusLive, type BusPosition } from '@campusbus/shared';
import { DEMO_BUSES, DEMO_ROUTES, type DemoRouteFixture } from './fixtures';
import type { DemoWorkspace } from './store';

// Simulated GPS for the demo. Positions are a pure function of the clock and each bus's runtime trip state:
// no timers run per bus, and nothing is recomputed unless a caller asks. Every output is labelled
// source "simulated" and is never read from a device, a real vehicle or the production database.

interface RouteGeometry {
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
  const geometry = { cumulative };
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
 * Live state for every demo bus, or only those on `routeId`, from the workspace's runtime state. A bus with no
 * trip has no position. An active bus's version rises with simulated time inside its current version band.
 */
export function demoBusStates(ws: DemoWorkspace, nowMs: number, routeId?: number): BusLive[] {
  const serverTime = new Date(nowMs).toISOString();
  return DEMO_BUSES
    .filter((bus) => routeId === undefined || bus.routeId === routeId)
    .map((bus): BusLive => {
      const route = DEMO_ROUTES.find((candidate) => candidate.id === bus.routeId);
      if (!route) throw new Error(`Demo bus ${bus.code} references an unknown route.`);
      const runtime = ws.runtimes.get(bus.id);
      const tripId = runtime?.tripId ?? null;
      const base = {
        busId: bus.id,
        busCode: bus.code,
        busStatus: 'active' as const,
        capacity: bus.capacity,
        registrationNumber: bus.registrationNumber,
        driverName: bus.driverName,
        routeId: route.id,
        routeCode: route.code,
        serverTime
      };
      if (!runtime || tripId === null) {
        return {
          ...base,
          passengerCount: null,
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
          version: runtime?.versionBase ?? 1
        };
      }
      const elapsedS = Math.max(0, (nowMs - runtime.startedAt) / 1000);
      const speed = speedAt(bus.baseSpeedMps, bus.id, elapsedS);
      const point = pointAlongRoute(route, bus.baseSpeedMps * elapsedS);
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
      const occupancy = ws.driver.occupancyByTrip.get(tripId);
      return {
        ...base,
        passengerCount: occupancy ?? Math.round(bus.capacity * 0.4 + 6 * Math.sin(elapsedS / 60 + bus.id)),
        tripId,
        tripActive: true,
        source: 'simulated',
        nextStopIndex: point.nextIndex,
        nextStopName: route.stops[point.nextIndex].name,
        completed: false,
        forecast: null,
        etaToNextStopS: Math.round(point.metersToNext / Math.max(speed, 1)),
        etaUncertaintyS: 30,
        position,
        version: runtime.versionBase + Math.floor(elapsedS)
      };
    });
}

/** The simulated fix for a running trip, used by the driver's sender so the driver and the Student see one route. */
export function demoFixForTrip(ws: DemoWorkspace, tripId: number, nowMs: number): { lat: number; lng: number; speedMps: number } | null {
  const bus = demoBusStates(ws, nowMs).find((candidate) => candidate.tripId === tripId);
  if (!bus?.position) return null;
  return { lat: bus.position.lat, lng: bus.position.lng, speedMps: bus.position.speedMps ?? 0 };
}
