import type { BusLive } from '@campusbus/shared';

// The assignment may have changed since the triggering transaction. Resolve the recipient
// from the very same SQL snapshot as the payload. Keep IDs outside serialized BusLive data.
const audience = new WeakMap<BusLive, number>();
export function recordAssignedRecipient(bus:BusLive,id:number):void { audience.set(bus,id); }
export function assignedRecipient(bus: BusLive): number | undefined {
  return audience.get(bus);
}
