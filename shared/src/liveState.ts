import type { BusLive } from './domain.js';

/**
 * Merges bus states from REST snapshots and socket events into the client's map.
 *
 * Every write that changes a bus's live state bumps its version, so a state with a lower version
 * is always older and is ignored. An equal version carries the same state and is accepted, which
 * keeps a re-delivered event harmless. Disabled buses stay in the map: removing them would also
 * remove the version needed to reject a late "active" event for the same bus.
 */
export function mergeBusState(prev: Record<number, BusLive>, incoming: readonly BusLive[]): Record<number, BusLive> {
  const next = { ...prev };
  for (const bus of incoming) {
    const current = next[bus.busId];
    if (current && bus.version < current.version) continue;
    next[bus.busId] = bus;
  }
  return next;
}
