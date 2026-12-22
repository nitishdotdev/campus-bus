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
    if (!this.inView(bus)) {
      const left = this.tombstones.get(bus.busId);
      if (left !== undefined && bus.version <= left) return false;
      this.recordEvent(bus.busId);
      return this.leave(bus.busId, bus.version);
    }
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
    this.recordEvent(busId);
    return this.leave(busId, version);
  }

  /** Applies a snapshot requested at `checkpoint`. Returns true when the visible buses changed. */
  snapshot(incoming: readonly BusLive[], checkpoint: number): boolean {
    const accepted = incoming.filter((b) => {
      if (!this.inView(b)) return false;
      const left = this.tombstones.get(b.busId);
      return left === undefined || b.version > left;
    });
    const present = new Set(accepted.map((b) => b.busId));
    // Every change bumps the version, so preserve existing object references for equal/older versions
    // while keeping them in `present` so they are not pruned below.
    const updates = accepted.filter((b) => {
      const current = this.buses[b.busId];
      return !current || b.version > current.version;
    });
    const next = mergeBusState(this.buses, updates);
    for (const id of Object.keys(next).map(Number)) {
      // An event at or before the checkpoint is reflected in the snapshot; a later one is not.
      if (!present.has(id) && (this.lastEventSeq.get(id) ?? 0) <= checkpoint) delete next[id];
    }
    const before = this.buses;
    const changed = Object.keys(next).length !== Object.keys(before).length
      || Object.keys(next).some((id) => next[Number(id)] !== before[Number(id)]);
    if (changed) this.buses = next;
    return changed;
  }

  private recordEvent(busId: number): void {
    this.seq += 1;
    this.lastEventSeq.set(busId, this.seq);
  }

  private leave(busId: number, version: number): boolean {
    this.tombstones.set(busId, Math.max(version, this.tombstones.get(busId) ?? -1));
    const current = this.buses[busId];
    // A newer state for this bus has already been applied; keep it.
    if (!current || current.version > version) return false;
    const { [busId]: _left, ...rest } = this.buses;
    this.buses = rest;
    return true;
  }
}
