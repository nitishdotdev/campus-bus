import { expect, it } from 'vitest';
import { predictArrivals } from '../src/services/arrivals.js';

const now = Date.UTC(2026, 0, 1);
const time = new Date(now).toISOString();
const fix = { lat: 20, lng: 77, accuracyM: 5, speedMps: 6, headingDeg: null, receivedAt: time, recordedAt: time };
const upcoming = [{ lat: 20.01, lng: 77, position: 2 }, { lat: 20, lng: 77, position: 3 }];
const recent = [55, 6, 5].map((speed, i) => ({ lat: 20 - i * 0.0002, lng: 77, speed, accuracy: 5, time: now - 3000*i }));

it('keeps loop order, ignores a speed spike and allows time for dwell', () => {
  const result = predictArrivals({ ...fix, speedMps: 55 }, { upcoming, recent }, now)!;
  expect(result.stops.map(s => s.position)).toEqual([2,3]);
  expect(result.stops.map(s => s.etaS)).toEqual([185,391]);
  expect(result.stops[1]!.remainingM).toBeCloseTo(2224, 0);
  expect(predictArrivals({ ...fix, speedMps: 55 }, { upcoming, recent }, now + 5000)).toEqual(result);
});

it('derives movement from accurate observations without a device velocity', () => {
  const samples = recent.map(s => ({ ...s, speed: null }));
  expect(predictArrivals({ ...fix, speedMps: null }, { upcoming, recent: samples }, now)?.stops[0]?.etaS).toBe(150);
});

it('withholds predictions on stale, inaccurate, stationary and completed traces', () => {
  expect(predictArrivals(fix, { upcoming }, now + 16000)).toBeNull();
  expect(predictArrivals({ ...fix, recordedAt: new Date(now - 30000).toISOString() }, { upcoming }, now)).toBeNull();
  expect(predictArrivals({ ...fix, speedMps: 0 }, { upcoming }, now)).toBeNull();
  expect(predictArrivals({ ...fix, accuracyM: 90 }, { upcoming }, now)).toBeNull();
  expect(predictArrivals(fix, { upcoming: [] }, now)).toBeNull();
  expect(predictArrivals(fix, { upcoming, recent: [{ ...recent[0]!, lat: 20, time: now - 12000 }] }, now)).toBeNull();
});

it('withholds an ETA when moving away from a missed stop without advancing to a nearby loop stop', () => {
  const receding = recent.map(s => ({ ...s, lat: 40 - s.lat }));
  expect(predictArrivals({ ...fix, lat: 19.999 }, { upcoming, recent: receding }, now)).toBeNull();
});
