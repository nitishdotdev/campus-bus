import type { BusLive } from './domain.js';
import { mergeBusState } from './liveState.js';

/**
 * The buses one live view (a route, or the whole fleet) currently shows, with the ordering rules that keep
 * it correct when updates, removals and snapshots arrive out of order.
 *
 * - A bus can leave the view at any time: reassigned to another route, unassigned, disabled, or its route disabled.
 *   The server sends a removal to the previous route, and any update whose route is outside the view also removes it.
 * - A removal is recorded as a tombstone at the bus's version. An older update or snapshot cannot bring the bus back.
 * - A snapshot is requested at a checkpoint. It reflects every event before that checkpoint, so it may remove a bus
 *   only if no event concerned that bus since then. A bus that changed while the request was in flight is kept
 *   until its own event is applied.
 *
 * The store is plain data with no React dependency, so these rules are tested directly.
 */
export class LiveBusView {
  private buses: Record<number, BusLive> = {};
  private seq = 0;
  private readonly lastEventSeq = new Map<number, number>();
  private readonly tombstones = new Map<number, number>();

  constructor(private readonly inView: (bus: BusLive) => boolean) {}

  /** Buses currently in the view. A new object whenever the content changed. */
  state(): Record<number, BusLive> {
    return this.buses;
  }

  /** Records the position in the event stream. Take it before a snapshot request is sent. */
  checkpoint(): number {
    return this.seq;
  }

  /** Applies a bus update. Returns true when the visible buses changed. */
  update(bus: BusLive): boolean {
    if (!this.inView(bus)) return this.remove(bus.busId, bus.version);
    const left = this.tombstones.get(bus.busId);
    if (left !== undefined && bus.version <= left) return false;
    // Every change bumps the version, so an equal or older version carries nothing new.
    const current = this.buses[bus.busId];
    if (current && bus.version <= current.version) return false;
    this.recordEvent(bus.busId);
    this.buses = mergeBusState(this.buses, [bus]);
    return true;
  }

  /** Applies a removal announced by the server for this view's route. */
  remove(busId: number, version: number): boolean {
    const left = this.tombstones.get(busId);
    if (left !== undefined && version <= left) return false;
    this.tombstones.set(busId, version);
    const current = this.buses[busId];
    // An older removal does not change the displayed bus. Recording it as a
    // new event would shield that bus from a pending authoritative snapshot.
    if (current && current.version > version) return false;
    this.recordEvent(busId);
    if (!current) return false;
    const { [busId]: _left, ...rest } = this.buses;
    this.buses = rest;
    return true;
  }

  /** Applies a snapshot requested at `checkpoint`. Returns true when the visible buses changed. */
  snapshot(incoming: readonly BusLive[], checkpoint: number): boolean {
    const present = new Set<number>();
    // Copy only on the first actual change. Repeated snapshots are common
    // after reconnect and must preserve the state reference for React.
    let next = this.buses;
    for (const bus of incoming) {
      if (!this.inView(bus)) continue;
      const id = bus.busId;
      const left = this.tombstones.get(id);
      if (left !== undefined && bus.version <= left) continue;
      present.add(id);
      const current = next[id];
      if (current && current.version >= bus.version) continue;
      if (next === this.buses) next = { ...next };
      next[id] = bus;
    }
    for (const key of Object.keys(this.buses)) {
      const id = Number(key);
      if (present.has(id) || (this.lastEventSeq.get(id) ?? 0) > checkpoint) continue;
      if (next === this.buses) next = { ...next };
      delete next[id];
    }
    if (next === this.buses) return false;
    this.buses = next;
    return true;
  }

  private recordEvent(busId: number): void {
    this.seq += 1;
    this.lastEventSeq.set(busId, this.seq);
  }
}
