// A slot is a whole process with one immutable database login. Replacing a
// college always waits for the previous process to exit before spawning.
type Slot = { id: number; pins: number; idleSince: number; stop: () => Promise<void> };
type Release = () => void;
export type LeaseTenant = (collegeId: number, residentOnly?: boolean) => Promise<Release | undefined>;

export function tenantSlots(start: (collegeId: number) => Promise<Slot['stop']>) {
  let resident: Slot | undefined;
  let drained: Release | undefined;
  let pending = Promise.resolve();
  let queued = 0;
  // FIFO also applies to residents. Once another college requests the slot,
  // new traffic cannot keep the current process pinned indefinitely.
  const serialize = <T>(op: () => Promise<T>) => {
    queued++;
    const result = pending.then(op).finally(() => { queued--; });
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  const lease: LeaseTenant = (id, residentOnly = false) => {
    if (queued >= 128) return Promise.reject(new Error('Tenant admission saturated'));
    const deadline = Date.now() + 8_000;
    return serialize(async () => {
      if (resident?.id !== id) {
        if (residentOnly) return;
        if (resident?.pins) {
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
            drained = () => { clearTimeout(timer); resolve(); };
          });
          drained = undefined;
        }
        if (resident?.pins || Date.now() >= deadline) throw new Error('College worker busy');
        await resident?.stop();
        resident = undefined;
        const stop = await start(id);
        resident = { id, pins: 0, idleSince: Date.now(), stop };
      }
      const slot = resident;
      slot.pins++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        slot.pins--;
        if (!residentOnly) slot.idleSince = Date.now();
        if (!slot.pins) drained?.();
      };
    });
  };
  const sweep = () => serialize(async () => {
    if (resident && !resident.pins && Date.now() - resident.idleSince >= 60_000) {
      await resident.stop();
      resident = undefined;
    }
  });
  return { lease, sweep };
}

// Only the credential-free gateway inherits this IPC channel. No SQL, URLs,
// request payloads or environment overrides are accepted by the supervisor.
export function gatewayTenantLeases(): LeaseTenant {
  if (!process.send) throw new Error('Missing private supervisor channel');
  let serial = 0;
  const pending = new Map<number, (state: string) => void>();
  process.on('message', (msg: { seq: number; state: string }) => pending.get(msg.seq)?.(msg.state));
  process.once('disconnect', () => process.exit(1));
  return (id, residentOnly = false) => new Promise((resolve, reject) => {
    if (pending.size >= 128) return reject(new Error('Tenant admission saturated'));
    const seq = ++serial;
    const release = () => process.send?.({ seq, action: 'release' });
    const finish = (state: string) => {
      pending.delete(seq);
      clearTimeout(timer);
      if (state === 'active') resolve(release);
      else if (state === 'asleep' && residentOnly) resolve(undefined);
      else reject(new Error('Tenant temporarily unavailable'));
    };
    const timer = setTimeout(() => { release(); finish('timeout'); }, 10_000);
    pending.set(seq, finish);
    process.send?.({ seq, id, action: residentOnly ? 'probe' : 'acquire' });
  });
}

export function serveTenantLeases(gateway: import('node:child_process').ChildProcess, lease: LeaseTenant, allowed: Set<number>) {
  const pins = new Map<number, Release | undefined>();
  gateway.on('message', async (msg: unknown) => {
    if (!msg || typeof msg !== 'object') return;
    const { seq, id, action } = msg as { seq: number; id: number; action: string };
    if (!Number.isSafeInteger(seq)) return;
    if (action === 'release') {
      pins.get(seq)?.();
      pins.delete(seq);
      return;
    }
    if (!allowed.has(id) || !['probe','acquire'].includes(action) || pins.has(seq) || pins.size >= 128) {
      gateway.send({ seq, state: 'busy' });
      return;
    }
    pins.set(seq, undefined);
    try {
      const release = await lease(id, action === 'probe');
      if (!pins.has(seq)) { release?.(); return; }
      if (release) pins.set(seq, release);
      else pins.delete(seq);
      gateway.send({ seq, state: release ? 'active' : 'asleep' });
    } catch {
      pins.delete(seq);
      gateway.send({ seq, state: 'busy' });
    }
  });
}
