import { describe, expect, it } from 'vitest';
import { driverCadence } from './driverCadence';
import type { Fix } from './gps';

function fix(overrides: Partial<Fix> = {}): Fix {
  return {
    lat: 28.67,
    lng: 77.45,
    accuracyM: 6,
    headingDeg: null,
    speedMps: 0,
    timestampMs: 1_000_000,
    ...overrides
  };
}

describe('driverCadence', () => {
  it('respects configured baseMs above 5000 ms for stationary regular updates', () => {
    const result = driverCadence(fix(), fix({ timestampMs: 990_000 }), null, 8_000, 50);
    expect(result).toEqual({ delay: 8_000, reason: 'Regular' });
  });

  it('backs off stationary constrained devices up to 15 s without speeding up a higher baseMs', () => {
    const prev = fix({ timestampMs: 990_000 });
    expect(driverCadence(fix(), prev, 'Low battery', 5_000, 50)).toEqual({ delay: 10_000, reason: 'Low battery' });
    expect(driverCadence(fix(), prev, 'Limited network', 8_000, 50)).toEqual({ delay: 15_000, reason: 'Limited network' });
    expect(driverCadence(fix(), prev, 'Low battery', 20_000, 50)).toEqual({ delay: 20_000, reason: 'Low battery' });
  });

  it('keeps moving updates responsive even when constrained or when baseMs exceeds 5000 ms', () => {
    const prev = fix({ timestampMs: 995_000 });
    expect(driverCadence(fix({ speedMps: 6 }), prev, null, 8_000, 50)).toEqual({ delay: 3_000, reason: 'Moving' });
    expect(driverCadence(fix({ speedMps: 2 }), prev, null, 8_000, 50)).toEqual({ delay: 4_000, reason: 'Moving' });
    expect(driverCadence(fix({ speedMps: 6 }), prev, 'Low battery', 5_000, 50)).toEqual({ delay: 5_000, reason: 'Low battery' });
  });

  it('holds poor-accuracy fixes at 5 s or configured baseMs, and pauses outside limits', () => {
    const prev = fix({ timestampMs: 995_000 });
    expect(driverCadence(fix({ accuracyM: 60 }), prev, null, 5_000, 50)).toEqual({ delay: 5_000, reason: 'Weak GPS' });
    expect(driverCadence(fix({ accuracyM: 60 }), prev, null, 9_000, 50)).toEqual({ delay: 9_000, reason: 'Weak GPS' });
    expect(driverCadence(fix({ accuracyM: 999 }), prev, null, 5_000, 50).delay).toBeNull();
  });
});
