import { DEFAULT_THRESHOLDS } from '@campusbus/shared';
import { expect, it } from 'vitest';
import { predictArrivals } from '../src/services/arrivals.js';
import { toBusLive, type LiveRow } from '../src/services/live.js';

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

it('uses deployment freshness for fleet projection without changing the motion evidence window', () => {
  const row = {
    trip_active: true, stop_count: 2, next_stop_index: 0,
    lat: fix.lat, lng: fix.lng, accuracy_m: fix.accuracyM, speed_mps: fix.speedMps,
    received_at: new Date(now), recorded_at: new Date(now), upcoming, recent
  } as LiveRow;
  const short = { ...DEFAULT_THRESHOLDS, liveMaxAgeS: 8 };
  const long = { ...DEFAULT_THRESHOLDS, liveMaxAgeS: 25 };
  expect(toBusLive(row, now + 7000, short).forecast?.expiresAt).toBe(new Date(now + 8000).toISOString());
  expect(toBusLive(row, now + 9000, short).forecast).toBeNull();
  expect(toBusLive(row, now + 20000, long).forecast?.expiresAt).toBe(new Date(now + 25000).toISOString());

  const stationary = [{ ...recent[0]!, lat: fix.lat, time: now - 12000 }];
  expect(predictArrivals(fix, { upcoming, recent: stationary }, now, short)).toBeNull();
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

it('detects a stop after motion even with a stale nonzero sensor speed and GPS jitter', () => {
  const samples = [0, 2, -1, 3, -60, -120].map((metres, i) => ({
    lat: fix.lat + metres / 111_195, lng: fix.lng, time: now - 4000 * i, accuracy: 5, speed: 6
  }));
  expect(predictArrivals(fix, { upcoming, recent: samples }, now)).toBeNull();
});

it('detects gradual divergence when no individual five-second step exceeds the threshold', () => {
  const samples = [0, 20, 40, 60].map((metres, i) => ({
    lat: fix.lat + metres / 111_195, lng: fix.lng, time: now - 5000 * i, accuracy: 5, speed: 4
  }));
  expect(predictArrivals({ ...fix, speedMps: 4 }, { upcoming, recent: samples }, now)).toBeNull();
});

it('does not reuse a prior speed across a gap in live fixes', () => {
  const prior = { ...recent[1]!, time: now - 30000 };
  expect(predictArrivals({ ...fix, speedMps: null }, { upcoming, recent: [prior] }, now)).toBeNull();
});

it('resumes after confirmed departure without carrying the dwell into the speed median', () => {
  const samples = [0, -30, -60, -60, -60].map((metres, i) => ({
    lat: fix.lat + metres / 111_195, lng: fix.lng, time: now - 3000 * i, accuracy: 5, speed: i < 2 ? 10 : 0
  }));
  expect(predictArrivals({ ...fix, speedMps: 10 }, { upcoming, recent: samples }, now)?.stops[0]?.etaS).toBe(111);
});

it('discounts upload delay without shifting the projected arrival or extending freshness', () => {
  const inputs = { upcoming, recent };
  const baseline = predictArrivals(fix, inputs, now)!;
  const received = now + 8000;
  const late = predictArrivals({ ...fix, receivedAt: new Date(received).toISOString() }, inputs, received)!;
  expect(late.expiresAt).toBe(baseline.expiresAt);
  expect(late.stops[0]!.etaS).toBe(baseline.stops[0]!.etaS - 8);
  expect(late.stops[0]!.arrivalAt).toBe(baseline.stops[0]!.arrivalAt);
  expect(late.stops[0]!.uncertaintyS).toBeGreaterThan(baseline.stops[0]!.uncertaintyS);
});

it('uses observed movement when a speed sensor sticks high during congestion', () => {
  const slow = [0, 5, 10, 15].map(seconds => ({
    lat: fix.lat - seconds * 3 / 111195, lng: fix.lng, accuracy: 3, speed: 18, time: now - seconds * 1000
  }));
  const forecast = predictArrivals({ ...fix, speedMps: 18 }, { upcoming, recent: slow }, now)!;
  expect(forecast.stops[0]!.etaS).toBe(371);
});

it('drops an impossible first velocity and withholds a conflicting pair without displacement', () => {
  expect(predictArrivals({ ...fix, speedMps: 55 }, { upcoming, recent: [recent[0]!] }, now)).toBeNull();
  const pair = [{ ...recent[0]!, speed: 6 }, { ...recent[1]!, speed: 25 }];
  expect(predictArrivals(fix, { upcoming, recent: pair }, now)).toBeNull();
});

it('withholds a lone velocity contradicted by stationary positions', () => {
  const samples = [0, 3000, 6000].map(age => ({
    lat: fix.lat, lng: fix.lng, time: now - age, accuracy: 5, speed: age === 0 ? 9 : null
  }));
  expect(predictArrivals({ ...fix, speedMps: 9 }, { upcoming, recent: samples }, now)).toBeNull();
});

it('withholds a return ETA at a repeated marker until departure is confirmed', () => {
  const loop = { upcoming: [{ lat: fix.lat, lng: fix.lng, position: 1 }], recent };
  const previous = { lat: fix.lat, lng: fix.lng, departed: false };
  expect(predictArrivals(fix, { ...loop, previous }, now)).toBeNull();
});

it('withholds an ETA for sustained lateral motion even with a reliable velocity', () => {
  const across = [0, 5, 10, 15].map(seconds => ({
    lat: fix.lat, lng: fix.lng - seconds * 0.0001, time: now - seconds * 1000, accuracy: 3, speed: 10
  }));
  expect(predictArrivals({ ...fix, speedMps: 10 }, { upcoming, recent: across }, now)).toBeNull();
});

it('includes uncertainty for a bend without changing the confirmed stop order', () => {
  const previous = { lat: 19.99, lng: 77, departed: true };
  const straight = predictArrivals(fix, { upcoming, recent, previous }, now)!;
  const bend = predictArrivals(fix, { upcoming, recent, previous: { ...previous, lng: 77.004 } }, now)!;
  expect(bend.stops[0]!.uncertaintyS).toBeGreaterThan(straight.stops[0]!.uncertaintyS);
  expect(bend.stops.map(s => s.position)).toEqual([2, 3]);
});

it('uses measured closing speed on the current segment without slowing later legs', () => {
  const diagonal = [0, 5, 10, 15].map(seconds => ({
    lat: fix.lat - seconds * 6 / 111195, lng: fix.lng - seconds * 8 / 104500,
    time: now - seconds * 1000, accuracy: 3, speed: 10
  }));
  const forecast = predictArrivals({ ...fix, speedMps: 10 }, { upcoming, recent: diagonal }, now)!;
  expect(forecast.stops[0]!.etaS).toBeGreaterThan(150);
  expect(forecast.stops[1]!.etaS - forecast.stops[0]!.etaS).toBeCloseTo(131, -1);
});

it('does not falsely suppress ETA on a curved 75-degree approach inside chord noise', () => {
  // Moving smoothly at ~5.5 m/s angled 75 degrees toward stop due north with 11 m GPS accuracy.
  const rad = (75 * Math.PI) / 180;
  const curved = [0, 5, 10, 15].map(seconds => ({
    lat: fix.lat - seconds * 5.5 * Math.cos(rad) / 111_195,
    lng: fix.lng - seconds * 5.5 * Math.sin(rad) / 104_500,
    time: now - seconds * 1000, accuracy: 11, speed: 5.5
  }));
  const forecast = predictArrivals({ ...fix, accuracyM: 11, speedMps: 5.5 }, { upcoming, recent: curved }, now);
  expect(forecast).not.toBeNull();
  expect(forecast!.stops[0]!.etaS).toBeGreaterThan(0);
});
