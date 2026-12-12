import { DEFAULT_THRESHOLDS, haversineMeters, type BusLive, type BusPosition, type LatLng } from '@campusbus/shared';

type Sample = LatLng & { time: number; speed: number | null; accuracy: number };
export type PredictionInputs = {
  upcoming?: (LatLng & { position: number })[];
  recent?: Sample[];
};

// No verified road geometry is stored. Follow the persistent cursor, never nearest-stop
// matching (a loop can visit the same coordinates twice). Distances are lower bounds.
export function predictArrivals(position: BusPosition, inputs: PredictionInputs, now: number): NonNullable<BusLive['forecast']> | null {
  const generated = Date.parse(position.receivedAt);
  const recorded = Date.parse(position.recordedAt);
  const expires = Math.min(generated, recorded) + DEFAULT_THRESHOLDS.liveMaxAgeS * 1000;
  if (now >= expires || position.accuracyM > DEFAULT_THRESHOLDS.poorAccuracyM) return null;
  const samples = (inputs.recent ?? []).filter(s => s.accuracy <= 50 && s.time <= recorded && recorded - s.time <= 45000);
  const next = inputs.upcoming?.[0];
  if (!next) return null;
  // If reliable fixes show the bus receding, don't predict an arrival or
  // jump the cursor. A detour and a missed stop are indistinguishable here.
  const earlier = samples.find(s => recorded - s.time >= 5000);
  if (earlier && haversineMeters(position, next) - haversineMeters(earlier, next) >
      Math.max(40, earlier.accuracy + position.accuracyM)) return null;
  const speeds = samples.flatMap(s => s.speed === null ? [] : [s.speed]).sort((a,b) => a-b);
  const first = samples.at(-1);
  const elapsed = first ? (recorded - first.time) / 1000 : 0;
  const displacement = first ? haversineMeters(first, position) : 0;
  const stationary = first && elapsed >= 10 && displacement <= Math.max(8, position.accuracyM + first.accuracy);
  if (stationary || (position.speedMps !== null && position.speedMps < 0.5)) return null;
  const observed = first && elapsed >= 5 && displacement > first.accuracy + position.accuracyM
    ? displacement / elapsed : null;
  const speed = speeds[Math.floor(speeds.length / 2)] ?? observed ?? position.speedMps;
  if (speed === null || speed < 0.5 || !Number.isFinite(speed)) return null;
  let previous: LatLng = position;
  let distance = 0;
  const stops = (inputs.upcoming ?? []).map((stop, index) => {
    distance += haversineMeters(previous, stop);
    previous = stop;
    // Explicit heuristic dwell allowance, not a historical observation.
    const etaS = Math.round(distance / Math.min(speed, 20) + index * 20);
    return { position: stop.position, remainingM: Math.round(distance), etaS,
      arrivalAt: new Date(generated + etaS * 1000).toISOString(), uncertaintyS: Math.ceil(60 + etaS * 0.5) };
  });
  return stops.length ? { generatedAt: position.receivedAt, expiresAt: new Date(expires).toISOString(),
    method: 'ordered-stops', confidence: 'low', stops } : null;
}
