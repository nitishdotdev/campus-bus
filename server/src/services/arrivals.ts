import { DEFAULT_THRESHOLDS, TELEMETRY_LIMITS, haversineMeters, type BusLive, type ForecastState, type StopForecast, type BusPosition, type FreshnessThresholds, type LatLng } from '@campusbus/shared';

type Sample = LatLng & { time: number; speed: number | null; accuracy: number };
export const MOTION_WINDOW_MS = 15_000;
type SegmentHistory = { basis: 'running' | 'arrival'; count: number; seconds: number; spread: number };
type Projection = {
  state: ForecastState;
  forecast: NonNullable<BusLive['forecast']> | null;
  dwelling: boolean;
};

export type PredictionInputs = {
  source?: BusLive['source'];
  previous?: (LatLng & { departed: boolean }) | null;
  upcoming?: (LatLng & { position: number; history?: SegmentHistory | null })[];
  recent?: Sample[];
};

function median(values: number[]): number | undefined {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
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
  if (speeds.length === 2 && reported > Math.min(speeds[0]!, speeds[1]!) * 2) return observed;
  if (observed !== undefined && (reported > observed * 2 || observed > reported * 2)) return observed;
  // On a sustained speed change the full-window median lags behind the
  // vehicle. Blend two robust windows only when the recent observations
  // agree with displacement. A single spike cannot drive the correction.
  if (observed !== undefined && speeds.length >= 5) {
    const newest = median(samples.slice(0, 3).map(s => s.speed).filter(
      (v): v is number => v !== null && v >= 0.5 && v <= TELEMETRY_LIMITS.maxSpeedMps));
    if (newest !== undefined && Math.abs(newest - observed) < Math.abs(reported - observed)) {
      return (newest + reported) / 2;
    }
  }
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
        // Lateral motion (cos >= ~81 deg) yields tiny positive chord gain that mimics closing;
        // treat near-perpendicular or receding motion as 0 while preserving curved approaches inside noise.
        if (gain <= 0 || gain < moved * 0.15) rates.push(0);
        else if (gain > noise) rates.push(gain / elapsed);
      }
    }
    if (sample.speed !== null && sample.speed < 0.5) break;
  }
  return rates.length >= 2 ? median(rates) : undefined;
}

// Compare two consecutive windows ending at this fix. Only report a trend
// when both intervals are long enough to distinguish movement from GPS noise.
function approachTrend(position: BusPosition, samples: Sample[], next: LatLng, recorded: number): StopForecast['trend'] {
  const middle = samples.find(s => recorded - s.time >= 5000);
  if (!middle) return;
  const start = samples.find(s => middle.time - s.time >= 5000);
  if (!start) return;
  const midDistance = haversineMeters(middle, next);
  const before = haversineMeters(start, next) - midDistance;
  const after = midDistance - haversineMeters(position, next);
  const firstNoise = start.accuracy + middle.accuracy;
  const lastNoise = middle.accuracy + position.accuracyM;
  if (before <= firstNoise || after <= lastNoise) return;
  const firstS = (middle.time - start.time) / 1000;
  const lastS = (recorded - middle.time) / 1000;
  const delta = after / lastS - before / firstS;
  if (Math.abs(delta) <= firstNoise / firstS + lastNoise / lastS) return 'steady';
  return delta > 0 ? 'earlier' : 'later';
}

export function predictArrivals(
  position: BusPosition, inputs: PredictionInputs, now: number, thresholds?: FreshnessThresholds
): Projection['forecast'] {
  return projectArrivals(position, inputs, now, thresholds).forecast;
}

function withoutForecast(state: ForecastState, dwelling = false): Projection {
  return { state, dwelling, forecast: null };
}

// Only confirmed stop order is persisted, not a verified road shape. Match
// the current leg, never a nearby later stop on a loop or after a detour.
export function projectArrivals(
  position: BusPosition | null,
  inputs: PredictionInputs,
  now: number,
  thresholds: FreshnessThresholds = DEFAULT_THRESHOLDS,
  active = true,
  completed = false
): Projection {
  if (!active) return withoutForecast('inactive');
  if (!position) return withoutForecast('no-fix');
  const generated = Date.parse(position.receivedAt);
  const recorded = Date.parse(position.recordedAt);
  const expires = Math.min(generated, recorded) + thresholds.liveMaxAgeS * 1000;
  if (!Number.isFinite(expires) || now >= expires) return withoutForecast('stale');
  if (position.accuracyM > thresholds.poorAccuracyM) return withoutForecast('poor-accuracy');

  const samples = (inputs.recent ?? []).filter(s => s.accuracy <= thresholds.poorAccuracyM &&
    s.time <= recorded && recorded - s.time <= MOTION_WINDOW_MS);
  const anchor = samples.find(s => recorded - s.time >= 10000);
  const stationary = (position.speedMps !== null && position.speedMps < 0.5) ||
    (!!anchor && samples.every(s => s.time < anchor.time ||
      haversineMeters(s, position) <= Math.max(8, position.accuracyM + s.accuracy)));
  // The trip cursor is advanced by confirmed dwell. Do not infer a second
  // arrival from a nearby stop or repeat the previous one after departure.
  const dwelling = !!inputs.previous && !inputs.previous.departed &&
    (stationary || position.speedMps === null);
  if (completed) return withoutForecast('completed', dwelling);
  if (stationary || dwelling) return withoutForecast('stationary', dwelling);
  const upcoming = inputs.upcoming;
  const next = upcoming?.[0];
  if (!next || !upcoming) return withoutForecast('unavailable');

  const remaining = haversineMeters(position, next);
  const leg = matchLeg(position, inputs.previous, next, remaining);
  if (!leg) return withoutForecast('unavailable');
  // Discard pre-dwell motion, which can point away from the next stop
  // on a return journey. Do not infer a skipped stop when diverging.
  const stopped = samples.findIndex(s => s.speed !== null && s.speed < 0.5);
  const motion = stopped < 0 ? samples : samples.slice(0, stopped + 1);
  if (motion.some(s => recorded - s.time >= 5000 && remaining - haversineMeters(s, next) >
    Math.max(40, s.accuracy + position.accuracyM))) return withoutForecast('off-course');

  const speed = movingSpeed(position, motion, recorded);
  if (speed === undefined || speed < 0.5 || !Number.isFinite(speed)) return withoutForecast('unavailable');
  const approach = approachSpeed(position, motion, next, remaining, recorded);
  if (approach !== undefined && approach < 0.5) return withoutForecast('off-course');
  const trend = approachTrend(position, motion, next, recorded);
  const cruise = Math.min(speed, 20);
  const closing = Math.min(approach ?? cruise, cruise);
  const delayS = Math.max(0, generated - recorded) / 1000;
  const sparsePenaltyS = motion.length < 2 ? 60 : 0;
  let previous: LatLng = position;
  let distance = 0;
  let elapsed = 0;
  let variability = 0;
  let historyUsed = false;
  let reliable = approach !== undefined && leg.deviation === 0 && position.accuracyM <= 15 && delayS <= 5;
  const stops: StopForecast[] = [];
  for (const [index, stop] of upcoming.entries()) {
    const segmentM = index === 0 ? leg.distance : haversineMeters(previous, stop);
    const length = index === 0 && inputs.previous ? haversineMeters(inputs.previous, stop) : segmentM;
    distance += segmentM;
    previous = stop;
    // Subsequent arrival-to-arrival intervals include boarding time. The
    // first leg has already left its origin, so use only observed running
    // time there. Never subtract an assumed dwell from historical data.
    const history = inputs.source === 'production' ? stop.history : null;
    const fraction = index === 0 && length > 0 ? segmentM / length : 1;
    const current = segmentM / (index === 0 ? closing : cruise);
    // The fallback keeps the existing nominal boarding allowance, distinct
    // from measured dwell. It contributes no historical confidence.
    let duration = current + (index === 0 ? 0 : 20);
    if (history && history.basis === (index === 0 ? 'running' : 'arrival') &&
        Number.isInteger(history.count) && history.count >= 3 &&
        Number.isFinite(history.seconds) && history.seconds > 0 && history.seconds <= 3600 &&
        history.spread >= 0 && history.spread < history.seconds &&
        history.seconds >= length / TELEMETRY_LIMITS.maxSpeedMps &&
        (index > 0 || (inputs.previous?.departed && length > 0 && fraction <= 1 && leg.deviation === 0))) {
      const historical = history.seconds * fraction;
      const dispersion = history.spread / history.seconds;
      // Prefer current congestion on this leg, route-specific medians on
      // later legs. A slow crawl now should not extrapolate across town.
      const weight = Math.min(1, history.count / 6) / (1 + dispersion);
      const share = index === 0 ? 0.25 * weight : 0.5 + 0.4 * weight;
      duration = index === 0 ? current + share * Math.max(0, historical - current)
        : historical * share + duration * (1 - share);
      variability += history.spread * fraction / 2;
      reliable &&= history.count >= 6 && dispersion <= 0.3;
      historyUsed ||= index > 0 || historical > current;
    } else {
      reliable = false;
    }
    elapsed += duration;
    const etaS = Math.max(0, Math.round(elapsed - delayS));
    const confidence = reliable && historyUsed ? 'medium' : 'low';
    stops.push({
      position: stop.position, remainingM: Math.round(distance), etaS, confidence, historyUsed,
      ...(trend ? { trend } : {}),
      arrivalAt: new Date(generated + etaS * 1000).toISOString(),
      uncertaintyS: Math.ceil(60 + etaS * (confidence === 'medium' ? 0.3 : 0.5) + delayS +
        position.accuracyM / speed + index * 10 + sparsePenaltyS + leg.deviation / cruise + variability)
    });
  }
  return {
    state: 'moving', dwelling: false,
    forecast: {
      generatedAt: position.receivedAt, expiresAt: new Date(expires).toISOString(),
      method: 'ordered-stops', confidence: stops[0]?.confidence ?? 'low', stops
    }
  };
}
