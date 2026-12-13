import { DEFAULT_THRESHOLDS, TELEMETRY_LIMITS, haversineMeters, type BusLive, type BusPosition, type FreshnessThresholds, type LatLng } from '@campusbus/shared';

type Sample = LatLng & { time: number; speed: number | null; accuracy: number };
export type PredictionInputs = {
  upcoming?: (LatLng & { position: number })[];
  recent?: Sample[];
};

function median(values: number[]): number | undefined {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/**
 * Compare GPS velocities with several time spans ending at this
 * fix. Short noisy steps accumulate distance even on a stationary phone. A
 * single long chord, meanwhile, can hide a turn or inherit an old outlier.
 */
function movingSpeed(position: BusPosition, samples: Sample[], recorded: number) {
  const speeds: number[] = [];
  const displacements: number[] = [];
  for (const sample of samples) {
    const elapsed = (recorded - sample.time) / 1000;
    if (elapsed >= 5) {
      const distance = haversineMeters(sample, position);
      if (distance > sample.accuracy + position.accuracyM &&
          distance <= TELEMETRY_LIMITS.maxSpeedMps * elapsed) {
        displacements.push(distance / elapsed);
      }
    }
    // The last stationary fix is a useful departure anchor. Everything
    // before it belongs to the previous leg.
    if (sample.speed !== null && sample.speed < 0.5) break;
    if (sample.speed !== null && sample.speed <= TELEMETRY_LIMITS.maxSpeedMps) speeds.push(sample.speed);
  }
  const observed = median(displacements);
  // A first fix can seed a low-confidence estimate with extra uncertainty.
  // Prefer displacement to a lone reading and withhold on unresolved conflict.
  const reported = median(speeds);
  if (reported === undefined) return observed;
  if (speeds.length === 1) {
    // One velocity reading can seed the first forecast, but should not
    // override five seconds of subsequent fixes with no measurable motion.
    if (observed === undefined && samples.some(s => recorded - s.time >= 5000)) return undefined;
    return observed ?? reported;
  }
  if (speeds.length === 2 && reported > speeds[0]! * 2) return observed;
  if (observed !== undefined && (reported > observed * 2 || observed > reported * 2)) return observed;
  return reported;
}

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
  if (!Number.isFinite(expires) || now >= expires || position.accuracyM > thresholds.poorAccuracyM) return null;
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

  const speed = movingSpeed(position, samples, recorded);
  if (speed === undefined || speed < 0.5 || !Number.isFinite(speed)) return null;
  // The position was observed at capture, not receipt. Do not add upload
  // latency to the countdown, or let a fast device clock extend the ETA.
  const delayS = Math.max(0, generated - recorded) / 1000;
  const sparsePenaltyS = samples.length < 2 ? 60 : 0;
  let previous: LatLng = position;
  let distance = 0;
  const stops = (inputs.upcoming ?? []).map((stop, index) => {
    distance += index === 0 ? remaining : haversineMeters(previous, stop);
    previous = stop;
    // Explicit heuristic dwell allowance, not a historical observation.
    const etaS = Math.max(0, Math.round(distance / Math.min(speed, 20) + index * 20 - delayS));
    return { position: stop.position, remainingM: Math.round(distance), etaS,
      arrivalAt: new Date(generated + etaS * 1000).toISOString(),
      uncertaintyS: Math.ceil(60 + etaS * 0.5 + delayS + position.accuracyM / speed + index * 10 + sparsePenaltyS) };
  });
  return stops.length ? { generatedAt: position.receivedAt, expiresAt: new Date(expires).toISOString(),
    method: 'ordered-stops', confidence: 'low', stops } : null;
}
