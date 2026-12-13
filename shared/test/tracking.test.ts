import { describe, expect, it } from 'vitest';
import { computeTrackingStatus } from '../src/tracking.js';

const base = { tripActive: true, viewerConnected: true, lastAcceptedAtMs: 1_000_000, accuracyM: 8, nowMs: 1_000_000 };

describe('computeTrackingStatus', () => {
  it('is SCHEDULED whenever no trip is active, even with old data', () => {
    expect(computeTrackingStatus({ ...base, tripActive: false, lastAcceptedAtMs: null })).toBe('SCHEDULED');
  });
  it('is OFFLINE when the viewer has no live channel', () => {
    expect(computeTrackingStatus({ ...base, viewerConnected: false })).toBe('OFFLINE');
  });
  it('is UNKNOWN before any accepted fix, never a guessed position', () => {
    expect(computeTrackingStatus({ ...base, lastAcceptedAtMs: null })).toBe('UNKNOWN');
  });
  it('is LIVE at exactly 15 seconds and DEGRADED just after', () => {
    expect(computeTrackingStatus({ ...base, nowMs: 1_015_000 })).toBe('LIVE');
    expect(computeTrackingStatus({ ...base, nowMs: 1_015_001 })).toBe('DEGRADED');
  });
  it('is DEGRADED for 15-60 s and STALE beyond 60 s', () => {
    expect(computeTrackingStatus({ ...base, nowMs: 1_060_000 })).toBe('DEGRADED');
    expect(computeTrackingStatus({ ...base, nowMs: 1_060_001 })).toBe('STALE');
  });
  it('does not make a delayed fix Live merely by receiving it', () => {
    expect(computeTrackingStatus({ ...base, lastCapturedAtMs: 980_000 })).toBe('DEGRADED');
    expect(computeTrackingStatus({ ...base, lastCapturedAtMs: 935_000 })).toBe('STALE');
    expect(computeTrackingStatus({ ...base, lastAcceptedAtMs: 935_000, lastCapturedAtMs: 1_000_000 })).toBe('STALE');
  });
  it('does not classify an invalid timestamp as Live', () => {
    expect(computeTrackingStatus({ ...base, lastCapturedAtMs: Number.NaN })).toBe('UNKNOWN');
  });
  it('is DEGRADED for poor accuracy even when fresh', () => {
    expect(computeTrackingStatus({ ...base, accuracyM: 80 })).toBe('DEGRADED');
  });
  it('honours configurable thresholds', () => {
    const status = computeTrackingStatus({ ...base, nowMs: 1_004_000, thresholds: { liveMaxAgeS: 3, staleAfterS: 8 } });
    expect(status).toBe('DEGRADED');
  });
  it('uses the configured stale boundary rather than the default 60 seconds', () => {
    const configured = { ...base, thresholds: { liveMaxAgeS: 2, staleAfterS: 8 } };
    expect(computeTrackingStatus({ ...configured, nowMs: 1_008_000 })).toBe('DEGRADED');
    expect(computeTrackingStatus({ ...configured, nowMs: 1_008_001 })).toBe('STALE');
  });
  it('uses the configured accuracy threshold even for a newly received fix', () => {
    const configured = { ...base, thresholds: { poorAccuracyM: 20 } };
    expect(computeTrackingStatus({ ...configured, accuracyM: 20 })).toBe('LIVE');
    expect(computeTrackingStatus({ ...configured, accuracyM: 21 })).toBe('DEGRADED');
  });
  it('treats clock skew (future receipt time) as age zero', () => {
    expect(computeTrackingStatus({ ...base, nowMs: 999_000 })).toBe('LIVE');
  });
});
