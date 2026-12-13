export interface FreshnessThresholds {
  /** Fixes at most this old (seconds) are LIVE. */
  liveMaxAgeS: number;
  /** Fixes older than this (seconds) are STALE. Between the two: DEGRADED. */
  staleAfterS: number;
  /** Fixes with accuracy above this (metres) are DEGRADED even when fresh. */
  poorAccuracyM: number;
}

export const DEFAULT_THRESHOLDS: FreshnessThresholds = {
  liveMaxAgeS: 15,
  staleAfterS: 60,
  poorAccuracyM: 50
};

export type TrackingStatus =
  | 'LIVE'
  | 'DEGRADED'
  | 'STALE'
  | 'OFFLINE'
  | 'SCHEDULED'
  | 'UNKNOWN';

export interface TrackingInput {
  /** A trip is currently active for this bus. */
  tripActive: boolean;
  /** The viewer has a live update channel to the server. */
  viewerConnected: boolean;
  /** Server receipt time of the last accepted fix (epoch ms), or null if none. */
  lastAcceptedAtMs: number | null;
  /** Device capture time of that fix (epoch ms), when available. */
  lastCapturedAtMs?: number;
  /** Accuracy of the last accepted fix in metres, or null. */
  accuracyM: number | null;
  /** Current time on the server's clock (epoch ms). */
  nowMs: number;
  thresholds?: Partial<FreshnessThresholds>;
}

/**
 * Derives what a viewer should be told about a bus's location. Order matters:
 * no trip means SCHEDULED regardless of data; a lost connection means OFFLINE
 * (we cannot know what changed); a bus with no accepted fix is UNKNOWN, never
 * a guessed position.
 */
export function computeTrackingStatus(input: TrackingInput): TrackingStatus {
  const t = { ...DEFAULT_THRESHOLDS, ...input.thresholds };
  if (!input.tripActive) return 'SCHEDULED';
  if (!input.viewerConnected) return 'OFFLINE';
  if (input.lastAcceptedAtMs === null) return 'UNKNOWN';
  const capturedAt = input.lastCapturedAtMs ?? input.lastAcceptedAtMs;
  if (![input.lastAcceptedAtMs, capturedAt, input.nowMs].every(Number.isFinite)) return 'UNKNOWN';
  // A recently delivered but old device fix cannot become Live again on receipt.
  const ageS = Math.max(0, (input.nowMs - Math.min(input.lastAcceptedAtMs, capturedAt)) / 1000);
  if (ageS > t.staleAfterS) return 'STALE';
  const poor = input.accuracyM !== null && input.accuracyM > t.poorAccuracyM;
  if (ageS > t.liveMaxAgeS || poor) return 'DEGRADED';
  return 'LIVE';
}

export const STATUS_LABEL: Record<TrackingStatus, string> = {
  LIVE: 'Live',
  DEGRADED: 'Weak signal',
  STALE: 'Last known',
  OFFLINE: 'Offline',
  SCHEDULED: 'Scheduled',
  UNKNOWN: 'Location unknown'
};
