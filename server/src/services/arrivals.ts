import { DEFAULT_THRESHOLDS, TELEMETRY_LIMITS, haversineMeters, type BusLive, type BusPosition, type FreshnessThresholds, type LatLng } from '@campusbus/shared';

type Sample = LatLng & { time: number; speed: number | null; accuracy: number };
export const MOTION_WINDOW_MS = 15_000;
export type PredictionInputs = {
  previous?: (LatLng & { departed: boolean }) | null;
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

/**
 * Project only onto the leg selected by the confirmed stop cursor. Stop
 * chords are useful on a straight road but cannot describe a bend. Use
 * cross-track distance to widen uncertainty, never to snap the public GPS
 * position, infer that a stop was served, or select another leg on a loop.
 */
function matchLeg(position: BusPosition, previous: PredictionInputs['previous'], next: LatLng, remaining: number) {
  if (!previous) return { distance: remaining, deviation: 0 };
  const length = haversineMeters(previous, next);
  const fromStart = haversineMeters(previous, position);
  // Outbound and return stops can share a marker. A forecast of zero
  // seconds at the start of a loop would imply a second arrival.
  if (!previous.departed && length <= position.accuracyM * 2) return null;
  if (length <= position.accuracyM * 2) return { distance: remaining, deviation: 0 };
  const along = (length ** 2 + fromStart ** 2 - remaining ** 2) / (2 * length);
  if (along < 0 || along > length) return { distance: remaining, deviation: 0 };
  const cross = Math.sqrt(Math.max(0, fromStart ** 2 - along ** 2));
  return cross <= position.accuracyM
    ? { distance: length - along, deviation: 0 }
    : { distance: remaining, deviation: cross - position.accuracyM };
}

// A vehicle travelling perpendicular to the next stop may have a perfectly
// valid road speed while making no progress towards the boarding point.
// Require multiple separated, precise observations before overriding speed.
function approachSpeed(position: BusPosition, samples: Sample[], next: LatLng, remaining: number, recorded: number) {
  const rates: number[] = [];
  for (const sample of samples) {
    const elapsed = (recorded - sample.time) / 1000;
    const noise = position.accuracyM + sample.accuracy;
    if (elapsed >= 5 && remaining > noise) {
      const moved = haversineMeters(sample, position);
      if (moved > Math.max(20, noise * 2) && moved <= TELEMETRY_LIMITS.maxSpeedMps * elapsed) {
        const gain = haversineMeters(sample, next) - remaining;
        rates.push(gain <= noise ? 0 : gain / elapsed);
      }
    }
    if (sample.speed !== null && sample.speed < 0.5) break;
  }
  return rates.length >= 2 ? median(rates) : undefined;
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
  // live.ts returns up to sixteen accepted fixes, newest first. A fresh
  // reading must not revive motion evidence from before a GPS outage. Keep
  // the motion evidence window independent of how long viewers see an ETA,
  // so a shorter live window still permits a ten-second stationary check.
  const samples = (inputs.recent ?? []).filter(s => s.accuracy <= thresholds.poorAccuracyM &&
    s.time <= recorded && recorded - s.time <= MOTION_WINDOW_MS);
  const next = inputs.upcoming?.[0];
  if (!next) return null;
  // If reliable fixes show the bus receding, don't predict an arrival or
  // jump the cursor. A detour and a missed stop are indistinguishable here.
  const remaining = haversineMeters(position, next);
  const leg = matchLeg(position, inputs.previous, next, remaining);
  if (!leg) return null;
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
  const approach = approachSpeed(position, samples, next, remaining, recorded);
  if (approach !== undefined && approach < 0.5) return null;
  const cruise = Math.min(speed, 20);
  // Apply slower measured approach only to this leg. A turn here says
  // nothing about speed on subsequent legs.
  const approachPenalty = approach !== undefined && approach < cruise
    ? leg.distance * (1 / approach - 1 / cruise) : 0;
  // The position was observed at capture, not receipt. Do not add upload
  // latency to the countdown, or let a fast device clock extend the ETA.
  const delayS = Math.max(0, generated - recorded) / 1000;
  const sparsePenaltyS = samples.length < 2 ? 60 : 0;
  let previous: LatLng = position;
  let distance = 0;
  const stops = (inputs.upcoming ?? []).map((stop, index) => {
    distance += index === 0 ? leg.distance : haversineMeters(previous, stop);
    previous = stop;
    // Explicit heuristic dwell allowance, not a historical observation.
    const etaS = Math.max(0, Math.round(distance / cruise + approachPenalty + index * 20 - delayS));
    return { position: stop.position, remainingM: Math.round(distance), etaS,
      arrivalAt: new Date(generated + etaS * 1000).toISOString(),
      uncertaintyS: Math.ceil(60 + etaS * 0.5 + delayS + position.accuracyM / speed + index * 10 +
        sparsePenaltyS + leg.deviation / cruise) };
  });
  return stops.length ? { generatedAt: position.receivedAt, expiresAt: new Date(expires).toISOString(),
    method: 'ordered-stops', confidence: 'low', stops } : null;
}
