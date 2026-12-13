import { DEFAULT_THRESHOLDS, haversineMeters, type BusLive, type BusPosition, type LatLng } from '@campusbus/shared';
import { assignedDriverName } from './adminModel';
import { demoRoadLegs } from './geography';
import type { DemoRouteFixture } from './fixtures';
import type { DemoWorkspace } from './store';

// Simulated GPS for the demo. Positions are a pure function of the clock and each bus's runtime trip state:
// no timers run per bus, and nothing is recomputed unless a caller asks. Every output is labelled
// source "simulated" and is never read from a device, a real vehicle or the production database.

type RouteStops = Pick<DemoRouteFixture, 'stops'>;
interface Leg {
  points: readonly LatLng[];
  cumulative: number[];
  lengthM: number;
}

// Admin stop edits replace the array. Never reuse a stale route by route ID.
const geometryCache = new WeakMap<RouteStops['stops'], Leg[] | null>();
const DWELL_S = 12;

function geometryFor({ stops }: RouteStops): Leg[] | null {
  const cached = geometryCache.get(stops);
  if (cached !== undefined) return cached;
  const roads = demoRoadLegs(stops);
  const legs = roads?.map(points => {
    const cumulative = [0];
    for (let i = 1; i < points.length; i++) {
      cumulative.push(cumulative[i - 1]! + haversineMeters(points[i - 1]!, points[i]!));
    }
    return { points, cumulative, lengthM: cumulative.at(-1)! };
  });
  const result = legs && legs.length === stops.length && legs.every(leg => leg.lengthM > 0) ? legs : null;
  geometryCache.set(stops, result);
  return result;
}

function onLeg(leg: Leg, distance: number): LatLng {
  const { points, cumulative, lengthM } = leg;
  if (distance <= 0) return points[0]!;
  if (distance >= lengthM) return points.at(-1)!;
  // Locate the current road segment without scanning the entire polyline on every tick.
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (hi + lo) >>> 1;
    if (cumulative[mid]! <= distance) lo = mid;
    else hi = mid;
  }
  const t = (distance - cumulative[lo]!) / (cumulative[hi]! - cumulative[lo]!);
  const a = points[lo]!, b = points[hi]!;
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** A distance lookup on the same verified geometry used for timed movement. */
export function pointAlongRoute(route: RouteStops, distance: number) {
  const legs = geometryFor(route);
  if (!legs?.length) throw new Error('No road geometry for this demo route.');
  const lengthM = legs.reduce((total, leg) => total + leg.lengthM, 0);
  let remaining = ((distance % lengthM) + lengthM) % lengthM;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!;
    if (remaining < leg.lengthM || i === legs.length - 1) {
      return { ...onLeg(leg, remaining), nextIndex: (i + 1) % legs.length, metersToNext: leg.lengthM - remaining };
    }
    remaining -= leg.lengthM;
  }
  throw new Error('Invalid route distance.');
}

/** One timeline drives GPS, speed and forecasts, including the stop dwell and loop closure. */
function motionAt(legs: Leg[], cruise: number, elapsedS: number) {
  const times = legs.map(leg => {
    const ramp = Math.min(6, leg.lengthM / cruise);
    return { ramp, travel: leg.lengthM / cruise + ramp };
  });
  const period = times.reduce((sum, time) => sum + time.travel + DWELL_S, 0);
  let seconds = elapsedS % period;
  let i = 0;
  while (i < legs.length - 1 && seconds >= times[i]!.travel + DWELL_S) {
    seconds -= times[i]!.travel + DWELL_S;
    i++;
  }
  const leg = legs[i]!;
  const { ramp, travel } = times[i]!;
  const remaining = travel - seconds;
  // Integrate linear acceleration and braking. A stopped vehicle stays pinned until departure.
  const speed = cruise * Math.max(0, Math.min(1, seconds / ramp, remaining / ramp));
  const distance = remaining <= 0 ? leg.lengthM
    : seconds < ramp ? cruise * seconds * seconds / (2 * ramp)
    : remaining < ramp ? leg.lengthM - cruise * remaining * remaining / (2 * ramp)
    : cruise * (seconds - ramp / 2);
  const nextIndex = (i + 1) % legs.length;
  return { ...onLeg(leg, distance), speed, nextIndex, remaining, metersToNext: leg.lengthM - distance, times };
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
      const legs = canRun ? geometryFor(route) : null;
      // Unknown custom stops have no licensed road path. Preserve trip state without fabricating a fix.
      if (!route || !runtime || tripId === null || !legs) {
        return {
          ...base,
          passengerCount: null,
          tripId,
          tripActive: tripId !== null,
          source: tripId === null ? null : 'simulated',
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
      const point = motionAt(legs, bus.baseSpeedMps, elapsedS);
      const nowIso = new Date(nowMs).toISOString();
      const position: BusPosition = {
        lat: point.lat,
        lng: point.lng,
        accuracyM: 5,
        headingDeg: null,
        speedMps: Math.round(point.speed * 10) / 10,
        recordedAt: nowIso,
        receivedAt: nowIso
      };
      // A negative time to arrival is an in-progress dwell, not a reason to skip the stop early.
      let remainingM = point.metersToNext;
      let remainingS = point.remaining;
      const uncertaintyS = 60;
      const forecast: NonNullable<BusLive['forecast']> = {
        generatedAt: nowIso,
        expiresAt: new Date(nowMs + DEFAULT_THRESHOLDS.liveMaxAgeS * 1000).toISOString(),
        method: 'ordered-stops',
        confidence: 'low',
        stops: route.stops.slice(point.nextIndex).map((_stop, index) => {
          const position = point.nextIndex + index;
          if (index > 0) {
            remainingM += legs[position - 1]!.lengthM;
            remainingS += DWELL_S + point.times[position - 1]!.travel;
          }
          const arrivalMs = nowMs + Math.round(remainingS * 1000);
          const etaS = Math.max(0, Math.ceil((arrivalMs - nowMs) / 1000));
          return { position, remainingM: Math.round(remainingM), etaS, arrivalAt: new Date(arrivalMs).toISOString(), uncertaintyS };
        })
      };
      const occupancy = ws.driver.occupancyByTrip.get(tripId);
      return {
        ...base,
        passengerCount: occupancy ?? Math.max(0, Math.min(bus.capacity, Math.round(bus.capacity * 0.4 + 6 * Math.sin(elapsedS / 60 + bus.id)))),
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
