import { DEFAULT_THRESHOLDS, haversineMeters, type BusLive, type BusPosition } from '@campusbus/shared';
import { assignedDriverName } from './adminModel';
import type { DemoRouteFixture } from './fixtures';
import type { DemoWorkspace } from './store';

// Simulated GPS for the demo. Positions are a pure function of the clock and each bus's runtime trip state:
// no timers run per bus, and nothing is recomputed unless a caller asks. Every output is labelled
// source "simulated" and is never read from a device, a real vehicle or the production database.

interface RouteGeometry {
  /** cumulative[i] is the distance in metres from stop 0 to stop i along the loop; the last value is the loop length. */
  cumulative: number[];
}

// Only stop geometry matters; Admin schedules can have nullable fields. Stop edits replace the array.
type RouteStops = Pick<DemoRouteFixture, 'stops'>;
const geometryCache = new WeakMap<RouteStops['stops'], RouteGeometry>();

function geometryFor({ stops }: RouteStops): RouteGeometry {
  const cached = geometryCache.get(stops);
  if (cached) return cached;
  const cumulative = [0];
  for (let i = 0; i < stops.length; i++) {
    const a = stops[i]!;
    const b = stops[(i + 1) % stops.length]!;
    cumulative.push(cumulative[i]! + haversineMeters(a, b));
  }
  const geometry = { cumulative };
  geometryCache.set(stops, geometry);
  return geometry;
}

/** Point along the loop after `distance` metres, plus the next stop index and metres remaining to it. */
export function pointAlongRoute(route: RouteStops, distance: number): { lat: number; lng: number; nextIndex: number; metersToNext: number } {
  const { cumulative } = geometryFor(route);
  const first = route.stops[0];
  if (!first) throw new Error('Cannot simulate a route with no stops.');
  const total = cumulative.at(-1) ?? 0;
  if (total <= 0) return { lat: first.lat, lng: first.lng, nextIndex: 0, metersToNext: 0 };
  const s = ((distance % total) + total) % total;
  let i = 0;
  while (i < route.stops.length - 1 && cumulative[i + 1]! <= s) i++;
  const a = route.stops[i]!;
  const b = route.stops[(i + 1) % route.stops.length]!;
  const startM = cumulative[i]!;
  const endM = cumulative[i + 1]!;
  const span = endM - startM;
  const t = span === 0 ? 0 : (s - startM) / span;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
    nextIndex: (i + 1) % route.stops.length,
    metersToNext: endM - s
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
  const { admin } = ws;
  return admin.buses
    .filter((bus) => !bus.archived && (routeId === undefined || bus.routeId === routeId))
    .map((bus): BusLive => {
      const route = admin.routes.find((candidate) => candidate.id === bus.routeId && !candidate.archived);
      const runtime = ws.runtimes.get(bus.id);
      // A bus can run only with an active route and an active bus. Otherwise it stays in the fleet with no position.
      const canRun = route?.status === 'active' && route.stops.length >= 2 && bus.status === 'active';
      const tripId = canRun ? (runtime?.tripId ?? null) : null;
      const base = {
        busId: bus.id,
        busCode: bus.code,
        busStatus: bus.status,
        capacity: bus.capacity,
        registrationNumber: bus.registrationNumber,
        driverName: assignedDriverName(admin, bus.id),
        routeId: route?.id ?? null,
        routeCode: route?.code ?? null,
        serverTime
      };
      if (!route || !runtime || tripId === null) {
        return {
          ...base,
          passengerCount: null,
          tripId: null,
          tripActive: false,
          source: null,
          nextStopIndex: 0,
          stopCount: route?.stops.length ?? 0,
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
      // Estimates use only the synthetic loop and current simulated speed, not road data.
      // Keep stops in increasing index order until the loop wraps, as the dashboard expects.
      const { cumulative } = geometryFor(route);
      const uncertaintyS = 60;
      const forecast: NonNullable<BusLive['forecast']> = {
        generatedAt: nowIso,
        expiresAt: new Date(nowMs + DEFAULT_THRESHOLDS.liveMaxAgeS * 1000).toISOString(),
        method: 'ordered-stops',
        confidence: 'low',
        stops: route.stops.slice(point.nextIndex).map((_stop, index) => {
          const position = point.nextIndex + index;
          const remainingM = Math.max(0, point.metersToNext + cumulative[position]! - cumulative[point.nextIndex]!);
          const etaS = Math.round(remainingM / Math.max(speed, 1));
          return { position, remainingM: Math.round(remainingM), etaS, arrivalAt: new Date(nowMs + etaS * 1000).toISOString(), uncertaintyS };
        })
      };
      const occupancy = ws.driver.occupancyByTrip.get(tripId);
      return {
        ...base,
        passengerCount: occupancy ?? Math.round(bus.capacity * 0.4 + 6 * Math.sin(elapsedS / 60 + bus.id)),
        tripId,
        tripActive: true,
        source: 'simulated',
        nextStopIndex: point.nextIndex,
        stopCount: route.stops.length,
        nextStopName: route.stops[point.nextIndex]?.name ?? null,
        completed: false,
        forecast,
        etaToNextStopS: forecast.stops[0]?.etaS ?? null,
        etaUncertaintyS: forecast.stops[0]?.uncertaintyS ?? null,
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
