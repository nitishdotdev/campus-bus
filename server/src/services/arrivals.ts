import { DEFAULT_THRESHOLDS, haversineMeters, type BusLive, type BusPosition, type FreshnessThresholds, type LatLng } from '@campusbus/shared';

type Sample = LatLng & { time: number; speed: number | null; accuracy: number };
export type PredictionInputs = {
  upcoming?: (LatLng & { position: number })[];
  recent?: Sample[];
};

// No verified road geometry is stored. Follow the persistent cursor, never nearest-stop
// matching (a loop can visit the same coordinates twice). Distances are lower bounds.
export function predictArrivals(
  position: BusPosition,
  inputs: PredictionInputs,
  now: number,
  thresholds: FreshnessThresholds = DEFAULT_THRESHOLDS
): NonNullable<BusLive['forecast']> | null {
  const generated = Date.parse(position.receivedAt);
  const recorded = Date.parse(position.recordedAt);
  const liveWindowMs = thresholds.liveMaxAgeS * 1000;
  const expires = Math.min(generated, recorded) + liveWindowMs;
  if (now >= expires || position.accuracyM > thresholds.poorAccuracyM) return null;
  // live.ts returns the nine newest accepted fixes, newest first. A fresh
  // reading must not revive motion evidence from before a GPS outage. Keep
  // the motion evidence window independent of how long viewers see an ETA,
  // so a shorter live window still permits a ten-second stationary check.
  const motionWindowMs = 15_000;
  const samples = (inputs.recent ?? []).filter(s => s.accuracy <= thresholds.poorAccuracyM &&
    s.time <= recorded && recorded - s.time <= motionWindowMs);
  const next = inputs.upcoming?.[0];
  if (!next) return null;
  // If reliable fixes show the bus receding, don't predict an arrival or
  // jump the cursor. A detour and a missed stop are indistinguishable here.
  const remaining = haversineMeters(position, next);
  if (samples.some(s => recorded - s.time >= 5000 && remaining - haversineMeters(s, next) >
    Math.max(40, s.accuracy + position.accuracyM))) return null;

  // Check a trailing dwell rather than comparing just the endpoints of
  // the entire trip sample window. Earlier movement can mask a new stop.
  const anchor = samples.find(s => recorded - s.time >= 10000);
  const stationary = anchor && samples.every(s => s.time < anchor.time ||
    haversineMeters(s, position) <= Math.max(8, position.accuracyM + s.accuracy));
  if (stationary || (position.speedMps !== null && position.speedMps < 0.5)) return null;

  // After a stop, only estimate from the current moving segment. A median
  // dominated by zero-speed dwell samples would hide a confirmed departure.
  const stoppedAt = samples.findIndex(s => s.speed !== null && s.speed < 0.5);
  const moving = stoppedAt < 0 ? samples : samples.slice(0, stoppedAt);
  const speeds = moving.flatMap(s => s.speed === null ? [] : [s.speed]).sort((a, b) => a - b);
  const first = stoppedAt < 0 ? samples.at(-1) : samples[stoppedAt];
  const elapsed = first ? (recorded - first.time) / 1000 : 0;
  const displacement = first ? haversineMeters(first, position) : 0;
  const observed = first && elapsed >= 5 && displacement > first.accuracy + position.accuracyM
    ? displacement / elapsed : null;
  const speed = speeds[Math.floor(speeds.length / 2)] ?? observed ?? position.speedMps;
  if (speed === null || speed < 0.5 || !Number.isFinite(speed)) return null;
  let previous: LatLng = position;
  let distance = 0;
  const stops = (inputs.upcoming ?? []).map((stop, index) => {
    distance += index === 0 ? remaining : haversineMeters(previous, stop);
    previous = stop;
    // Explicit heuristic dwell allowance, not a historical observation.
    const etaS = Math.round(distance / Math.min(speed, 20) + index * 20);
    return { position: stop.position, remainingM: Math.round(distance), etaS,
      arrivalAt: new Date(generated + etaS * 1000).toISOString(), uncertaintyS: Math.ceil(60 + etaS * 0.5) };
  });
  return stops.length ? { generatedAt: position.receivedAt, expiresAt: new Date(expires).toISOString(),
    method: 'ordered-stops', confidence: 'low', stops } : null;
}
