import { haversineMeters, type LatLng } from './geo.js';

export interface GeofenceConfig {
  /** Radius around a stop that counts as being at the stop (metres). */
  radiusM: number;
  /** Minimum time inside the radius before the stop is marked reached (ms). */
  dwellMs: number;
  /** Fixes less accurate than this (metres) reset the current dwell. */
  maxAccuracyM: number;
}

export const DEFAULT_GEOFENCE: GeofenceConfig = {
  radiusM: 50,
  dwellMs: 5_000,
  maxAccuracyM: 50
};

export interface ProgressState {
  /** Index of the next stop not yet reached. Equals stops.length when the route is complete. */
  nextIndex: number;
  /** Cleared on arrival. A later visit to the same place needs evidence of leaving. */
  departedPrevious?: boolean;
  /** Stop currently being confirmed (inside its radius) and when it was first entered. */
  candidate: { index: number; sinceMs: number } | null;
}

export interface FixSample extends LatLng {
  accuracyM: number;
  recordedAtMs: number;
  speedMps?: number | null;
}

export function initialProgress(): ProgressState {
  return { nextIndex: 0, candidate: null };
}

/**
 * Advances the ordered-stop cursor. The index only ever moves forward by one
 * stop per confirmed arrival, so jitter around a stop cannot skip stops or
 * move the cursor backwards. Arrival requires consecutive accurate fixes inside
 * the radius spanning at least `dwellMs`; any fix outside the radius cancels it.
 */
export function advanceProgress(
  stops: readonly LatLng[],
  state: ProgressState,
  fix: FixSample,
  cfg: GeofenceConfig = DEFAULT_GEOFENCE,
  // Supplied by the trip service from the persisted candidate window. Keep the
  // cursor serializable so a server restart never resets an in-progress dwell.
  dwellFixes: readonly FixSample[] = []
): ProgressState {
  if (state.nextIndex >= stops.length) return state;
  // A drive-through can span the whole dwell period inside a wide fence.
  // GPS speed is optional, so also check displacement before confirmation.
  if (!(fix.accuracyM <= cfg.maxAccuracyM)) {
    return state.candidate ? { ...state, candidate: null } : state;
  }
  const stop = stops[state.nextIndex];
  if (!stop) return state;
  const distance = haversineMeters(fix, stop);
  const previous = stops[state.nextIndex - 1];
  // For overlapping fences, staying at the last boarding point cannot also
  // serve the next stop. Require a clear shift towards the next marker.
  const previousDistance = previous ? haversineMeters(fix, previous) : Infinity;
  // A fix whose entire accuracy circle clears the fence proves departure.
  // Persist that evidence even when no new stop is in range.
  if (previous && !state.departedPrevious && previousDistance > cfg.radiusM + fix.accuracyM) {
    state = { ...state, departedPrevious: true };
  }
  const ambiguous = !state.departedPrevious && previousDistance <= cfg.radiusM &&
    previousDistance <= distance + Math.min(10, fix.accuracyM);
  if (distance > cfg.radiusM || ambiguous) {
    return state.candidate ? { ...state, candidate: null } : state;
  }
  const candidate =
    // A suspended tab cannot prove continuous dwell across a long gap.
    state.candidate?.index === state.nextIndex &&
    fix.recordedAtMs - state.candidate.sinceMs <= cfg.dwellMs + 15000
      ? state.candidate
      : { index: state.nextIndex, sinceMs: fix.recordedAtMs };
  if (fix.recordedAtMs - candidate.sinceMs >= cfg.dwellMs) {
    // A stale device speed can persist at a standstill. Overrule it only
    // when accurate positions corroborate a full dwell within GPS noise.
    const reportsMotion = (fix.speedMps ?? 0) > 2;
    let stationaryEvidence = false;
    for (const prior of dwellFixes) {
      if (prior.recordedAtMs < candidate.sinceMs || prior.recordedAtMs >= fix.recordedAtMs) continue;
      const seconds = (fix.recordedAtMs - prior.recordedAtMs) / 1000;
      // Poor precision cannot relax the dwell test to an entire fence.
      const noise = Math.min(10, Math.max(5, prior.accuracyM + fix.accuracyM));
      const moved = haversineMeters(prior, fix);
      if (prior.recordedAtMs === candidate.sinceMs && moved <= noise) stationaryEvidence = true;
      if (moved > (reportsMotion ? noise : noise + Math.min(10, seconds * 2))) {
        // This may be the first stopped fix after braking. Start timing here.
        return { ...state, candidate: { index: state.nextIndex, sinceMs: fix.recordedAtMs } };
      }
    }
    if (reportsMotion && !stationaryEvidence) return { ...state, candidate: null };
    return { nextIndex: state.nextIndex + 1, candidate: null };
  }
  return { ...state, candidate };
}

export interface EtaEstimate {
  etaS: number;
  uncertaintyS: number;
}

/**
 * Approximate ETA using only reliable recent speed, bounded to 3-20 m/s
 * (about 11-72 km/h) so that a single bad reading cannot produce absurd
 * numbers. Returns null when speed is unknown or too old; callers must then
 * show "unavailable" rather than inventing a figure.
 */
export function estimateEta(
  remainingM: number,
  speedMps: number | null,
  speedAgeS: number | null
): EtaEstimate | null {
  if (speedMps === null || speedAgeS === null || speedAgeS > 120) return null;
  if (!Number.isFinite(speedMps) || remainingM < 0) return null;
  const v = Math.min(20, Math.max(3, speedMps));
  const etaS = remainingM / v;
  return { etaS: Math.round(etaS), uncertaintyS: Math.round(60 + 0.4 * etaS) };
}
