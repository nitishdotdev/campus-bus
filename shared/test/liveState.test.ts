import { describe, expect, it } from 'vitest';
import { mergeBusState } from '../src/liveState.js';
import type { BusLive } from '../src/domain.js';

function bus(overrides: Partial<BusLive>): BusLive {
  return {
    busId: 1, busCode: 'B1', capacity: 30, registrationNumber: null, busStatus: 'active',
    driverName: 'Driver', passengerCount: null, routeId: 1, routeCode: 'R1', tripId: null, tripActive: false,
    source: null, nextStopIndex: 0, stopCount: 3, nextStopName: 'Gate', completed: false,
    etaToNextStopS: null, etaUncertaintyS: null, position: null, version: 1, serverTime: '2026-12-08T00:00:00.000Z',
    ...overrides
  } as BusLive;
}

describe('mergeBusState', () => {
  it('ignores an older snapshot that arrives after a newer event', () => {
    const newer = bus({ version: 5, driverName: null });
    const state = mergeBusState({}, [newer]);
    const olderSnapshot = bus({ version: 4, driverName: 'Released driver' });
    expect(mergeBusState(state, [olderSnapshot])[1]).toEqual(newer);
  });

  it('accepts a newer state and an equal-version re-delivery of the same state', () => {
    const first = bus({ version: 2 });
    const state = mergeBusState({}, [first]);
    const next = bus({ version: 3, driverName: 'New' });
    expect(mergeBusState(state, [next])[1]).toEqual(next);
    expect(mergeBusState(state, [first])[1]).toEqual(first);
  });

  it('keeps a disabled bus so a late active event cannot resurrect it', () => {
    const active = bus({ version: 4 });
    const disabled = bus({ version: 5, busStatus: 'disabled', routeId: null, routeCode: null });
    let state = mergeBusState({}, [active]);
    state = mergeBusState(state, [disabled]);
    expect(state[1]?.busStatus).toBe('disabled');
    // A replayed event from before the disable must not bring the bus back.
    state = mergeBusState(state, [active]);
    expect(state[1]?.busStatus).toBe('disabled');
  });

  it('does not mutate the previous state', () => {
    const prev = { 1: bus({ version: 1 }) };
    const copy = JSON.stringify(prev);
    mergeBusState(prev, [bus({ version: 2 })]);
    expect(JSON.stringify(prev)).toBe(copy);
  });
});
