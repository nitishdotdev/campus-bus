import { expect, it } from 'vitest';
import { reconcileBuses } from '../src/lib/liveSnapshot';

const a = { busId: 1, version: 4 }, b = { busId: 2, version: 1 };
it('removes a bus no longer in an authoritative route/fleet snapshot', () => {
  expect(reconcileBuses({ 1: a, 2: b }, [a], new Set())).toEqual({ 1: a });
});
it('keeps a newly arrived bus when an earlier snapshot finishes late', () => {
  expect(reconcileBuses({ 1: a, 2: b }, [a], new Set([2]))).toEqual({ 1: a, 2: b });
});
it('an individual update cannot erase peers or roll back later telemetry', () => {
  expect(reconcileBuses({ 1: a, 2: b }, [{ ...a, version: 3 }])).toEqual({ 1: a, 2: b });
});
