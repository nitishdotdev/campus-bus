import { describe, expect, it } from 'vitest';
import type { BusLive } from '@campusbus/shared';
import { createClockObserver, sameForecastState } from './live';

function bus(overrides: Partial<BusLive> = {}): BusLive {
  return {
    busId: 1, busCode: 'B1', routeId: 1, routeCode: 'R1', tripId: 10, tripActive: true,
    source: 'production', nextStopIndex: 0, stopCount: 3, nextStopName: 'Gate', completed: false,
    atStopPosition: null, forecastState: 'moving', etaToNextStopS: 120, etaUncertaintyS: 30,
    forecast: {
      generatedAt: '2026-12-21T10:00:00.000Z',
      expiresAt: '2026-12-21T10:05:00.000Z',
      method: 'ordered-stops',
      confidence: 'medium',
      stops: [{ position: 0, remainingM: 400, etaS: 120, arrivalAt: '2026-12-21T10:02:00.000Z', uncertaintyS: 30 }]
    },
    position: null, version: 1, serverTime: '2026-12-21T10:00:00.000Z',
    ...overrides
  };
}

describe('createClockObserver', () => {
  it('ignores isolated delayed replies but recovers downward after repeated lower samples', () => {
    const clock = createClockObserver();
    const t0 = Date.parse('2026-12-21T10:00:00.000Z');
    expect(clock.observe('2026-12-21T10:00:10.000Z', t0)).toBe(10_000);
    // Single slow response (12 s lower) must not wind the clock backward.
    expect(clock.observe('2026-12-21T09:59:58.000Z', t0)).toBe(10_000);
    expect(clock.observe('2026-12-21T10:00:09.500Z', t0)).toBe(10_000);
    // Three consecutive lower samples after an NTP jump adjust downward to the highest recent sample.
    expect(clock.observe('2026-12-21T09:59:30.000Z', t0)).toBe(10_000);
    expect(clock.observe('2026-12-21T09:59:31.000Z', t0)).toBe(10_000);
    expect(clock.observe('2026-12-21T09:59:29.500Z', t0)).toBe(-29_000);
  });

  it('ignores invalid timestamps', () => {
    const clock = createClockObserver();
    expect(clock.observe('not-a-date', 1000)).toBeNull();
    expect(clock.current()).toBe(0);
  });
});

describe('sameForecastState', () => {
  it('matches identical projected states and detects ETA or state changes', () => {
    const a = bus();
    const b = bus();
    expect(sameForecastState(a, b)).toBe(true);
    expect(sameForecastState(a, bus({ etaToNextStopS: 119 }))).toBe(false);
    expect(sameForecastState(a, bus({ forecastState: 'stale' }))).toBe(false);
    expect(sameForecastState(a, bus({
      forecast: {
        ...a.forecast!,
        stops: [{ ...a.forecast!.stops[0]!, etaS: 119 }]
      }
    }))).toBe(false);
  });
});
