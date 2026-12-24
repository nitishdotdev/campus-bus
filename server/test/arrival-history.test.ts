import { expect, it } from 'vitest';
import { predictArrivals, type PredictionInputs } from '../src/services/arrivals.js';

const now = Date.UTC(2026, 0, 1);
const time = new Date(now).toISOString();
const fix = { lat: 20, lng: 77, accuracyM: 3, speedMps: 10, headingDeg: null, receivedAt: time, recordedAt: time };
const running = { basis: 'running', seconds: 400, count: 6, spread: 30 } as const;
const arrival = { basis: 'arrival', seconds: 240, count: 6, spread: 25 } as const;
const next = { lat: 20.01, lng: 77, position: 1 };
const later = { lat: 20.02, lng: 77, position: 2 };
const inputs: PredictionInputs = {
  source: 'production',
  previous: { lat: 19.99, lng: 77, departed: true },
  recent: [0, 5, 10].map(seconds => ({
    lat: fix.lat - seconds * 10 / 111195, lng: fix.lng, accuracy: 3, speed: 10, time: now - seconds * 1000
  })),
  upcoming: [{ ...next, history: running }, { ...later, history: arrival }]
};

function forecast(overrides: Partial<PredictionInputs> = {}) {
  return predictArrivals(fix, { ...inputs, ...overrides }, now)!.stops;
}
const baseline = forecast({ upcoming: [next, later] });

it('uses departure-to-arrival observations only on the leg already in progress', () => {
  const stops = forecast();
  expect(stops.map(stop => stop.historyUsed)).toEqual([true, true]);
  expect(stops[0]!.etaS).toBeGreaterThan(baseline[0]!.etaS);
  expect(stops[1]!.etaS - stops[0]!.etaS).toBeGreaterThan(baseline[1]!.etaS - baseline[0]!.etaS);
  expect(stops[0]!.confidence).toBe('medium');
  expect(forecast({ upcoming: [{ ...next, history: arrival }, { ...later, history: running }] })).toEqual(baseline);
});

it('does not apply production history to simulated or unclassified trips', () => {
  expect(forecast({ source: 'simulated' })).toEqual(baseline);
  expect(forecast({ source: null })).toEqual(baseline);
});

it('withholds confidence for small measured running samples even with strong later evidence', () => {
  const stops = forecast({ upcoming: [{ ...next, history: { ...running, count: 3 } }, { ...later, history: arrival }] });
  expect(stops.map(stop => stop.confidence)).toEqual(['low', 'low']);
  expect(stops[0]!.historyUsed).toBe(true);
});

it('rejects unsupported, unstable or physically impossible summaries without losing the live projection', () => {
  for (const patch of [{ count: 2 }, { seconds: 2 }, { seconds: Infinity }, { spread: 401 }, { spread: -10 }]) {
    expect(forecast({ upcoming: [{ ...next, history: { ...running, ...patch } }, later] })).toEqual(baseline);
  }
});
