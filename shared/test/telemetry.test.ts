import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { validateSample, type PreviousSample } from '../src/telemetry.js';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const good = { lat: 28.6692, lng: 77.4538, accuracyM: 8, seq: 2, recordedAt: iso(NOW) };
const prev: PreviousSample = { lat: 28.6692, lng: 77.4538, accuracyM: 8, seq: 1, recordedAtMs: NOW - 5_000 };

describe('validateSample', () => {
  it('accepts a good first sample', () => {
    expect(validateSample({ ...good, seq: 1 }, null, NOW)).toEqual({ ok: true });
  });
  it('rejects invalid and placeholder coordinates', () => {
    expect(validateSample({ ...good, lat: 91 }, null, NOW)).toEqual({ ok: false, reason: 'INVALID_COORDINATES' });
    expect(validateSample({ ...good, lat: 0, lng: 0 }, null, NOW)).toEqual({ ok: false, reason: 'INVALID_COORDINATES' });
    expect(validateSample({ ...good, lng: Number.NaN }, null, NOW)).toEqual({ ok: false, reason: 'INVALID_COORDINATES' });
  });
  it('rejects unusable accuracy', () => {
    expect(validateSample({ ...good, accuracyM: 900 }, null, NOW)).toEqual({ ok: false, reason: 'LOW_ACCURACY' });
    expect(validateSample({ ...good, accuracyM: -1 }, null, NOW)).toEqual({ ok: false, reason: 'LOW_ACCURACY' });
  });
  it('rejects future and stale timestamps, and unparseable ones', () => {
    expect(validateSample({ ...good, recordedAt: iso(NOW + 60_000) }, null, NOW)).toEqual({ ok: false, reason: 'FUTURE_TIMESTAMP' });
    expect(validateSample({ ...good, recordedAt: iso(NOW - 3_600_000) }, null, NOW)).toEqual({ ok: false, reason: 'STALE_TIMESTAMP' });
    expect(validateSample({ ...good, recordedAt: 'yesterday' }, null, NOW)).toEqual({ ok: false, reason: 'INVALID_TIMESTAMP' });
  });
  it('rejects timezone ambiguity and normalized dates while accepting equivalent offsets', () => {
    for (const recordedAt of ['2026-12-03T12:00:00', '2026-11-31T12:00:00Z', '2026-12-02T24:00:00Z']) {
      expect(validateSample({ ...good, recordedAt }, null, NOW)).toEqual({ ok: false, reason: 'INVALID_TIMESTAMP' });
    }
    expect(validateSample({ ...good, recordedAt: '2026-12-03T17:30:00.000123+05:30' }, null, NOW)).toEqual({ ok: true });
  });
  it('treats a repeated seq as an idempotent duplicate', () => {
    expect(validateSample({ ...good, seq: 1 }, prev, NOW)).toEqual({ ok: false, reason: 'DUPLICATE' });
  });
  it('rejects out-of-order seq or timestamps', () => {
    expect(validateSample({ ...good, seq: 0 }, prev, NOW)).toEqual({ ok: false, reason: 'OUT_OF_ORDER' });
    expect(validateSample({ ...good, recordedAt: iso(NOW - 6_000) }, prev, NOW)).toEqual({ ok: false, reason: 'OUT_OF_ORDER' });
  });
  it('rejects implausible jumps but allows jitter inside GPS uncertainty', () => {
    const jump = { ...good, lat: 28.6692 + 0.05 };
    expect(validateSample(jump, prev, NOW)).toEqual({ ok: false, reason: 'IMPLAUSIBLE_SPEED' });
    const jitter = { ...good, lat: 28.6692 + 0.00003 }; // about 3 m
    expect(validateSample(jitter, prev, NOW)).toEqual({ ok: true });
  });

  it('property: any accepted sample has a strictly larger seq and timestamp than its predecessor', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: -600_000, max: 60_000 }),
        fc.double({ min: -0.5, max: 0.5, noNaN: true }),
        (seq, deltaMs, dLat) => {
          const cand = { lat: 28.6692 + dLat, lng: 77.4538, accuracyM: 10, seq, recordedAt: iso(NOW + deltaMs) };
          const verdict = validateSample(cand, prev, NOW);
          if (verdict.ok) {
            expect(seq).toBeGreaterThan(prev.seq);
            expect(NOW + deltaMs).toBeGreaterThan(prev.recordedAtMs);
          }
        }
      ),
      { numRuns: 500 }
    );
  });
});
