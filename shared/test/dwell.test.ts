import { expect, it } from 'vitest';
import { advanceProgress, initialProgress } from '../src/stops.js';

it('requires a new full dwell after a low-confidence fix interrupts stop confirmation', () => {
  const stop = { lat: 28.6692, lng: 77.4538 };
  const stops = [stop];
  const config = { radiusM: 50, dwellMs: 5_000, maxAccuracyM: 50 };
  let state = initialProgress();
  function observe(recordedAtMs: number, accuracyM: number) {
    state = advanceProgress(stops, state, { ...stop, recordedAtMs, accuracyM }, config);
    return state;
  }

  observe(0, 10);
  expect(observe(4_000, 51)).toEqual({ nextIndex: 0, candidate: null });
  // The bus now has five seconds since first entry but no continuous reliable dwell.
  expect(observe(5_000, 50)).toEqual({ nextIndex: 0, candidate: { index: 0, sinceMs: 5_000 } });
  expect(observe(9_999, 10).nextIndex).toBe(0);
  expect(observe(10_000, 10)).toEqual({ nextIndex: 1, candidate: null });
});
