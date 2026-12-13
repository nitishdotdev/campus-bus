import { haversineMeters, isValidLatLng, type LatLng } from './geo.js';

export interface TelemetryLimits {
  /** Fixes less accurate than this are rejected outright (metres). */
  maxAccuracyM: number;
  /** Device clocks may run this far ahead of the server (seconds). */
  maxFutureSkewS: number;
  /** Samples older than this are rejected (seconds). */
  maxAgeS: number;
  /** Speed ceiling used for plausibility (m/s). 40 m/s is about 144 km/h. */
  maxSpeedMps: number;
}

export const TELEMETRY_LIMITS: TelemetryLimits = {
  maxAccuracyM: 500,
  maxFutureSkewS: 30,
  maxAgeS: 600,
  maxSpeedMps: 40
};

export interface TelemetryInput extends LatLng {
  seq: number;
  accuracyM: number;
  recordedAt: string;
}

export interface PreviousSample extends LatLng {
  seq: number;
  accuracyM: number;
  recordedAtMs: number;
}

export type RejectReason =
  | 'INVALID_COORDINATES'
  | 'LOW_ACCURACY'
  | 'INVALID_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'STALE_TIMESTAMP'
  | 'DUPLICATE'
  | 'OUT_OF_ORDER'
  | 'IMPLAUSIBLE_SPEED';

export type Verdict = { ok: true } | { ok: false; reason: RejectReason };

// Date.parse accepts local dates and silently normalizes impossible days.
// Require a zoned ISO instant while preserving fractional-second retries.
const FIX_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
function captureTime(value: string): number {
  if (!FIX_TIME.test(value)) return NaN;
  const date = value.slice(0, 10);
  const midnight = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

/**
 * Decides whether a sample may be accepted after the previous accepted sample
 * of the same trip. Duplicates (same seq) are reported separately so that the
 * client's bounded retries are idempotent. The speed check allows for GPS
 * uncertainty at both ends, so jitter is never mistaken for movement.
 */
export function validateSample(
  s: TelemetryInput,
  prev: PreviousSample | null,
  nowMs: number,
  limits: TelemetryLimits = TELEMETRY_LIMITS
): Verdict {
  if (!isValidLatLng(s)) return { ok: false, reason: 'INVALID_COORDINATES' };
  if (!Number.isFinite(s.accuracyM) || s.accuracyM < 0 || s.accuracyM > limits.maxAccuracyM) {
    return { ok: false, reason: 'LOW_ACCURACY' };
  }
  const recordedMs = captureTime(s.recordedAt);
  if (!Number.isFinite(recordedMs)) return { ok: false, reason: 'INVALID_TIMESTAMP' };
  if (recordedMs > nowMs + limits.maxFutureSkewS * 1000) {
    return { ok: false, reason: 'FUTURE_TIMESTAMP' };
  }
  if (recordedMs < nowMs - limits.maxAgeS * 1000) {
    return { ok: false, reason: 'STALE_TIMESTAMP' };
  }
  if (prev) {
    if (s.seq === prev.seq) return { ok: false, reason: 'DUPLICATE' };
    if (s.seq < prev.seq || recordedMs <= prev.recordedAtMs) {
      return { ok: false, reason: 'OUT_OF_ORDER' };
    }
    const dtS = (recordedMs - prev.recordedAtMs) / 1000;
    const distance = haversineMeters(prev, s);
    const allowed = limits.maxSpeedMps * dtS + prev.accuracyM + s.accuracyM;
    if (distance > allowed) return { ok: false, reason: 'IMPLAUSIBLE_SPEED' };
  }
  return { ok: true };
}
