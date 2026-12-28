import { describe, expect, it } from 'vitest';
import { LiveBusView } from '../src/liveView.js';
import type { BusLive } from '../src/domain.js';

const ROUTE_A = 1;
const ROUTE_B = 2;

function bus(overrides: Partial<BusLive>): BusLive {
  return {
    busId: 10, busCode: 'B10', capacity: 30, registrationNumber: null, busStatus: 'active',
    driverName: 'Driver', passengerCount: null, routeId: ROUTE_A, routeCode: 'A', tripId: null, tripActive: false,
    source: null, nextStopIndex: 0, stopCount: 3, nextStopName: 'Gate', completed: false,
    etaToNextStopS: null, etaUncertaintyS: null, position: null, version: 1, serverTime: '2026-12-09T00:00:00.000Z',
    ...overrides
  } as BusLive;
}

/** A view that shows the buses on Route A, like a student's route panel. */
const routeA = () => new LiveBusView((b) => b.routeId === ROUTE_A);
const ids = (view: LiveBusView) => Object.keys(view.state()).map(Number).sort((a, b) => a - b);

describe('LiveBusView', () => {
  it('shows a bus that is published to the view', () => {
    const view = routeA();
    expect(view.update(bus({ version: 2 }))).toBe(true);
    expect(ids(view)).toEqual([10]);
  });

  it('removes a bus when its update says it moved to another route', () => {
    const view = routeA();
    view.update(bus({ version: 2 }));
    expect(view.update(bus({ version: 3, routeId: ROUTE_B }))).toBe(true);
    expect(ids(view)).toEqual([]);
  });

  it('removes a bus on a scoped removal from its previous route', () => {
    const view = routeA();
    view.update(bus({ version: 2 }));
    expect(view.remove(10, 3)).toBe(true);
    expect(ids(view)).toEqual([]);
  });

  it('does not let an older update restore a bus that left the view', () => {
    const view = routeA();
    view.update(bus({ version: 2 }));
    view.remove(10, 5);
    expect(view.update(bus({ version: 4 }))).toBe(false);
    expect(ids(view)).toEqual([]);
  });

  it('does not let an older snapshot restore a bus that left the view', () => {
    const view = routeA();
    const checkpoint = view.checkpoint();
    view.update(bus({ version: 2 }));
    view.remove(10, 5);
    view.snapshot([bus({ version: 4 })], checkpoint);
    expect(ids(view)).toEqual([]);
  });

  it('accepts a bus again when it returns to the view with a newer version', () => {
    const view = routeA();
    view.update(bus({ version: 2 }));
    view.remove(10, 5);
    view.update(bus({ version: 6 }));
    expect(ids(view)).toEqual([10]);
  });

  it('keeps a newer state when a removal arrives with an older version', () => {
    const view = routeA();
    view.update(bus({ version: 8 }));
    expect(view.remove(10, 5)).toBe(false);
    expect(ids(view)).toEqual([10]);
  });

  it('drops a bus absent from a snapshot taken after its last event (reconnect after a missed removal)', () => {
    const view = routeA();
    view.update(bus({ version: 2 }));
    const checkpoint = view.checkpoint();
    expect(view.snapshot([], checkpoint)).toBe(true);
    expect(ids(view)).toEqual([]);
  });

  it('keeps a bus that changed while a snapshot was in flight, even though the snapshot omits it', () => {
    const view = routeA();
    view.update(bus({ version: 2, busId: 10 }));
    const checkpoint = view.checkpoint();
    // A new bus joins the route while the snapshot request is in flight.
    view.update(bus({ busId: 11, version: 3 }));
    view.snapshot([bus({ version: 2, busId: 10 })], checkpoint);
    expect(ids(view)).toEqual([10, 11]);
  });

  it('applies a snapshot that adds buses and reports the change', () => {
    const view = routeA();
    const checkpoint = view.checkpoint();
    expect(view.snapshot([bus({ version: 1 })], checkpoint)).toBe(true);
    expect(ids(view)).toEqual([10]);
  });

  it('reports no change for a repeated snapshot', () => {
    const view = routeA();
    const first = bus({ version: 1 });
    const checkpoint = view.checkpoint();
    view.snapshot([first], checkpoint);
    expect(view.snapshot([first], view.checkpoint())).toBe(false);
  });

  it('ignores duplicate updates of the same version', () => {
    const view = routeA();
    const first = bus({ version: 2, driverName: 'One' });
    view.update(first);
    expect(view.update(bus({ version: 2, driverName: 'One' }))).toBe(false);
    expect(view.state()[10]?.driverName).toBe('One');
  });

  it('keeps buses of other routes out of a route view even when a snapshot includes them', () => {
    const view = routeA();
    const checkpoint = view.checkpoint();
    view.snapshot([bus({ version: 1, busId: 10 }), bus({ version: 1, busId: 20, routeId: ROUTE_B })], checkpoint);
    expect(ids(view)).toEqual([10]);
  });

  it('a fleet view shows every bus, including buses with no route', () => {
    const fleet = new LiveBusView(() => true);
    fleet.update(bus({ version: 1, busId: 10, routeId: null }));
    fleet.update(bus({ version: 1, busId: 20, routeId: ROUTE_B }));
    expect(ids(fleet)).toEqual([10, 20]);
  });
});

describe('route snapshot and delayed removal ordering', () => {
  it('marks a first removal before initial load so offline fallback cannot restore cached buses', () => {
    const view = routeA();
    expect(view.remove(10, 2)).toBe(false);
    expect(view.checkpoint()).toBeGreaterThan(0);
    expect(view.update(bus({ version: 2 }))).toBe(false);
  });

  it('does not let stale removal events suppress an authoritative empty snapshot', () => {
    for (const kind of ['remove', 'reassign'] as const) {
      for (let current = 2; current <= 7; current++) {
        for (let stale = 1; stale < current; stale++) {
          const view = routeA();
          view.update(bus({ version: current }));
          const checkpoint = view.checkpoint();
          if (kind === 'remove') view.remove(10, stale);
          else view.update(bus({ version: stale, routeId: ROUTE_B }));
          expect(view.snapshot([], checkpoint)).toBe(true);
          expect(ids(view)).toEqual([]);
        }
      }
    }
  });

  it('preserves in-flight updates and immutable state across duplicate snapshot rows', () => {
    const view = routeA();
    const first = bus({ version: 1 });
    view.update(first);
    const original = view.state();
    const checkpoint = view.checkpoint();
    view.update(bus({ busId: 11, version: 2 }));
    const newest = bus({ version: 4 });
    expect(view.snapshot([first, newest, bus({ version: 3 })], checkpoint)).toBe(true);
    expect(view.state()[10]).toBe(newest);
    expect(ids(view)).toEqual([10, 11]);
    expect(original).toEqual({ 10: first });
    const unchanged = view.state();
    expect(view.snapshot([newest, newest], checkpoint)).toBe(false);
    expect(view.state()).toBe(unchanged);
  });
});
