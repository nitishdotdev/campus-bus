import { describe, expect, it, vi } from 'vitest';
import { tenantSlots } from '../src/runtimeTenantSlots.js';

function fixture() {
  const live = new Set<number>();
  const start = vi.fn(async (id: number) => {
    if (live.size >= 1 || live.has(id)) throw new Error('Overlapping process lifetime');
    live.add(id);
    return async () => { await Promise.resolve(); live.delete(id); };
  });
  return { ...tenantSlots(start), live, start };
}
describe('bounded tenant processes', () => {
  it('coalesces concurrent activation and never evicts a pinned process', async () => {
    const { lease, live, start } = fixture();
    const [a,b] = await Promise.all([lease(1), lease(1)]);
    expect(start).toHaveBeenCalledTimes(1);
    a!(); a!();
    const next = lease(2);
    const later = lease(1);
    await Promise.resolve();
    expect([...live]).toEqual([1]);
    b!();
    const c = await next;
    expect([...live]).toEqual([2]);
    c!();
    (await later)!();
    expect([...live]).toEqual([1]);
  });
  it('bounds waits without interrupting an active operation', async () => {
    vi.useFakeTimers();
    try {
      const { lease, live } = fixture();
      const release = await lease(1);
      const rejected = expect(lease(2)).rejects.toThrow('busy');
      await vi.advanceTimersByTimeAsync(8_001);
      await rejected;
      expect([...live]).toEqual([1]);
      release!();
    } finally { vi.useRealTimers(); }
  });
  it('probes do not revive idle colleges or extend their lifetime', async () => {
    vi.useFakeTimers();
    try {
      const { lease, sweep, live } = fixture();
      expect(await lease(1,true)).toBeUndefined();
      (await lease(1))!();
      vi.advanceTimersByTime(50_000);
      const release = await lease(1,true);
      vi.advanceTimersByTime(11_000);
      await sweep();
      expect(live.size).toBe(1);
      release!();
      await sweep();
      expect(live.size).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('reaps each process before the slot is reused', async () => {
    const { lease, live } = fixture();
    for (let id = 1; id <= 30; id++) (await lease(id))!();
    expect([...live]).toEqual([30]);
  });
  it('fails closed on startup errors and permits a clean retry', async () => {
    const { lease, live, start } = fixture();
    start.mockRejectedValueOnce(new Error('Invalid binding'));
    await expect(lease(7)).rejects.toThrow('Invalid binding');
    expect(live.size).toBe(0);
    (await lease(7))!();
    expect([...live]).toEqual([7]);
  });
});
