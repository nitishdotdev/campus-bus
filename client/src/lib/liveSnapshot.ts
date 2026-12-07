/** Full REST/socket snapshots are authoritative for membership. An update received *after*
 * the request started must survive a late response. Individual updates never delete other buses. */
export function reconcileBuses<T extends { busId: number; version: number }>(
  current: Record<number, T>, incoming: T[], keepAbsent?: ReadonlySet<number>
): Record<number, T> {
  const next: Record<number, T> = keepAbsent ? {} : { ...current };
  if (keepAbsent) for (const id of keepAbsent) { if (current[id]) next[id] = current[id]!; }
  for (const bus of incoming) {
    const old = current[bus.busId];
    next[bus.busId] = old && old.version > bus.version ? old : bus;
  }
  return next;
}
