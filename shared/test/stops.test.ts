import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { advanceProgress, initialProgress, estimateEta, type FixSample, type ProgressState } from '../src/stops.js';
import { haversineMeters } from '../src/geo.js';

// Three stops roughly 1 km apart near Ghaziabad (placeholder coordinates for tests only).
const stops = [
  { lat: 28.6692, lng: 77.4538 },
  { lat: 28.6692, lng: 77.4638 },
  { lat: 28.6692, lng: 77.4738 }
];
const at = (p: { lat: number; lng: number }, t: number, accuracyM = 5): FixSample => ({ ...p, accuracyM, recordedAtMs: t });
const offset = (p: { lat: number; lng: number }, metres: number) => ({ lat: p.lat + metres / 111_320, lng: p.lng });

function run(fixes: FixSample[]): ProgressState {
  return fixes.reduce((st, f) => advanceProgress(stops, st, f), initialProgress());
}

describe('advanceProgress (geofence)', () => {
  it('requires fresh dwell after a suspended GPS watch', () => {
    expect(run([at(stops[0]!, 0), at(stops[0]!, 60_000)]).nextIndex).toBe(0);
    expect(run([at(stops[0]!, 0), at(stops[0]!, 60_000), at(stops[0]!, 65_000)]).nextIndex).toBe(1);
  });
  it('advances after a dwell inside the radius', () => {
    const st = run([at(stops[0]!, 0), at(stops[0]!, 5_000)]);
    expect(st.nextIndex).toBe(1);
  });
  it('does not advance on a single fix inside the radius', () => {
    expect(run([at(stops[0]!, 0)]).nextIndex).toBe(0);
  });
  it('cancels a candidate when the bus leaves the radius', () => {
    const st = run([at(stops[0]!, 0), at(offset(stops[0]!, 200), 2_000), at(stops[0]!, 6_000)]);
    expect(st.nextIndex).toBe(0);
  });
  it('ignores inaccurate fixes for arrival', () => {
    const st = run([at(stops[0]!, 0, 5), at(stops[0]!, 5_000, 120)]);
    expect(st.nextIndex).toBe(0);
  });
  it('never advances past the last stop (route complete)', () => {
    const fixes: FixSample[] = [];
    let t = 0;
    for (const s of stops) {
      fixes.push(at(s, t), at(s, t + 5_000));
      t += 10_000;
    }
    fixes.push(at(stops[2]!, t + 10_000), at(stops[2]!, t + 20_000));
    expect(run(fixes).nextIndex).toBe(3);
  });

  it('property: jitter around a stop never advances the cursor without a dwell', () => {
    // Alternating inside/outside fixes, each 1 s apart, never accumulate 5 s of continuous presence.
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 60 }), (n) => {
        const fixes: FixSample[] = [];
        for (let i = 0; i < n; i++) {
          const p = i % 2 === 0 ? stops[0]! : offset(stops[0]!, 300);
          fixes.push(at(p, i * 1_000));
        }
        expect(run(fixes).nextIndex).toBe(0);
      }),
      { numRuns: 200 }
    );
  });

  it('property: the cursor is monotonic, bounded by stop count, and advances at most one stop per confirmed arrival', () => {
    const fixArb = fc.record({
      stop: fc.integer({ min: 0, max: 2 }),
      offsetM: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 400 })),
      accuracyM: fc.integer({ min: 1, max: 90 }),
      dt: fc.integer({ min: 1, max: 4_000 })
    });
    fc.assert(
      fc.property(fc.array(fixArb, { maxLength: 80 }), (raw) => {
        let t = 0;
        let st = initialProgress();
        let prevIndex = 0;
        for (const r of raw) {
          t += r.dt;
          const base = stops[r.stop]!;
          const fix = at(r.offsetM === 0 ? base : offset(base, r.offsetM), t, r.accuracyM);
          const before = st.nextIndex;
          st = advanceProgress(stops, st, fix);
          expect(st.nextIndex).toBeGreaterThanOrEqual(prevIndex);
          expect(st.nextIndex - before).toBeLessThanOrEqual(1);
          expect(st.nextIndex).toBeLessThanOrEqual(stops.length);
          prevIndex = st.nextIndex;
        }
      }),
      { numRuns: 300 }
    );
  });

  it('sanity: the test stops are about 1 km apart', () => {
    expect(haversineMeters(stops[0]!, stops[1]!)).toBeGreaterThan(900);
  });
});

describe('estimateEta', () => {
  it('returns null when speed is unknown or old', () => {
    expect(estimateEta(1000, null, null)).toBeNull();
    expect(estimateEta(1000, 8, 200)).toBeNull();
  });
  it('bounds the speed used to avoid absurd figures', () => {
    expect(estimateEta(600, 0.1, 5)?.etaS).toBe(200); // clamped to 3 m/s
    expect(estimateEta(600, 500, 5)?.etaS).toBe(30); // clamped to 20 m/s
  });
});

describe('dwell evidence from persisted telemetry', () => {
  it('rejects a drive-through without a velocity sensor and starts timing at the braking point', () => {
    const entry = at(offset(stops[0]!, -30), 0);
    const braking = at(offset(stops[0]!, 15), 6000);
    const first = advanceProgress(stops, initialProgress(), entry);
    const second = advanceProgress(stops, first, braking, undefined, [entry]);
    expect(second).toEqual({ nextIndex: 0, candidate: { index: 0, sinceMs: 6000 } });
    const stopped = at(offset(stops[0]!, 14), 11000);
    expect(advanceProgress(stops, second, stopped, undefined, [braking, entry]).nextIndex).toBe(1);
  });

  it('requires stationary evidence to override a stuck velocity reading', () => {
    const entry = { ...at(stops[0]!, 0), speedMps: 6 };
    const first = advanceProgress(stops, initialProgress(), entry);
    const next = { ...entry, recordedAtMs: 5000 };
    expect(advanceProgress(stops, first, next).nextIndex).toBe(0);
    expect(advanceProgress(stops, first, next, undefined, [entry]).nextIndex).toBe(1);
    const moving = { ...next, ...offset(stops[0]!, 15) };
    expect(advanceProgress(stops, first, moving, undefined, [entry]).nextIndex).toBe(0);
  });

  it('does not double-count one dwell at two nearby stops', () => {
    const nearby = [stops[0]!, offset(stops[0]!, 30)];
    const trace = [0, 5000, 10000, 15000].map(t => at(nearby[0]!, t));
    const state = trace.reduce((cursor, fix) => advanceProgress(nearby, cursor, fix), initialProgress());
    expect(state).toEqual({ nextIndex: 1, candidate: null });
    const arrival = advanceProgress(nearby, state, at(nearby[1]!, 20000));
    expect(advanceProgress(nearby, arrival, at(nearby[1]!, 25000)).nextIndex).toBe(2);
  });
});

describe('return visits to the same boarding point', () => {
  it('requires leaving the previous fence before confirming an identical stop', () => {
    const origin = stops[0]!;
    const loop = [origin, origin];
    const reached = { nextIndex: 1, candidate: null };
    const uncertain = advanceProgress(loop, reached, at(offset(origin, 60), 1000, 20));
    expect(advanceProgress(loop, uncertain, at(origin, 5000)).candidate).toBeNull();
    const departed = advanceProgress(loop, uncertain, at(offset(origin, 100), 10000));
    expect(departed.departedPrevious).toBe(true);
    const back = at(origin, 30000);
    const returning = advanceProgress(loop, departed, back);
    expect(advanceProgress(loop, returning, at(origin, 35000), undefined, [back])).toEqual({ nextIndex: 2, candidate: null });
  });

  it('does not treat a forty metre crossing as dwell when accuracy is poor', () => {
    const entry = at(offset(stops[0]!, -20), 0, 20);
    const exit = at(offset(stops[0]!, 20), 5000, 20);
    const started = advanceProgress(stops, initialProgress(), entry);
    expect(advanceProgress(stops, started, exit, undefined, [entry]).nextIndex).toBe(0);
  });
});
