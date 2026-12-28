import { afterEach, describe, expect, it, vi } from 'vitest';
import { startDriverGpsLease } from './driverGpsOwner';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Deterministic in-process arbitration; no browser permission or location is assumed. */
function fixture() {
  let previous = Promise.resolve();
  const request = vi.fn((_name: string, options: LockOptions, lock: () => Promise<void>) => {
    const result = previous.then(async () => {
      if (options.signal?.aborted) throw new Error('aborted');
      await lock();
    });
    previous = result.catch(() => {});
    return result;
  });
  const locks = { request } as unknown as LockManager;
  function tab(initiallyVisible: boolean, sequence = vi.fn(async (): Promise<number | null> => 4)) {
    let visible = initiallyVisible;
    let lease: { status: string; lastSeq?: number; signal?: AbortSignal } | null = null;
    const driver = startDriverGpsLease(locks, 12, () => visible, current => { lease = current; }, sequence);
    return {
      ...driver, sequence, state: () => lease,
      visible: (value: boolean) => { visible = value; driver.visibilitychange(); }
    };
  }
  return { tab, request };
}

afterEach(() => vi.useRealTimers());

describe('driver GPS ownership', () => {
  it('does not compete while hidden and waits for the new server sequence after quick handover', async () => {
    vi.useFakeTimers();
    const { tab, request } = fixture();
    const a = tab(true);
    const refreshed = deferred<number>();
    const b = tab(false, vi.fn(() => refreshed.promise));
    a.resume();
    b.resume();
    await vi.advanceTimersByTimeAsync(10);
    expect(request).toHaveBeenCalledTimes(1);
    const oldSignal = a.state()?.signal;
    expect(a.state()?.status).toBe('owner');

    b.visible(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(b.sequence).not.toHaveBeenCalled();
    a.visible(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(oldSignal?.aborted).toBe(true);
    expect(b.sequence).toHaveBeenCalledOnce();
    expect(b.state()?.status).toBe('checking');
    refreshed.resolve(72);
    await vi.advanceTimersByTimeAsync(10);
    expect(b.state()).toMatchObject({ status: 'owner', lastSeq: 72 });
    b.stop();
  });

  it('supports standby, pagehide and BFCache restore without starting another lease while hidden', async () => {
    vi.useFakeTimers();
    const { tab, request } = fixture();
    const a = tab(true);
    const b = tab(true);
    a.resume();
    b.resume();
    await vi.advanceTimersByTimeAsync(550);
    expect(a.state()?.status).toBe('owner');
    expect(b.state()?.status).toBe('standby');
    a.pagehide();
    a.visible(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(b.state()?.status).toBe('owner');
    expect(request).toHaveBeenCalledTimes(2);
    a.pageshow();
    await vi.advanceTimersByTimeAsync(550);
    expect(a.state()?.status).toBe('standby');
    b.visible(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(a.state()?.status).toBe('owner');
    expect(a.sequence).toHaveBeenCalledTimes(2);
    a.stop();
  });

  it('does not grant ownership after a delayed read resolves on a hidden tab', async () => {
    vi.useFakeTimers();
    const { tab } = fixture();
    const refreshed = deferred<number>();
    const a = tab(true, vi.fn(() => refreshed.promise));
    a.resume();
    await vi.advanceTimersByTimeAsync(10);
    const signal = (a.sequence.mock.calls as unknown as [[number, AbortSignal]])[0][1];
    a.visible(false);
    refreshed.resolve(60);
    await vi.advanceTimersByTimeAsync(10);
    expect(signal.aborted).toBe(true);
    expect(a.state()).toBeNull();
  });

  it.each(['hide', 'pagehide', 'stop'])('hands off on %s even when the old sequence read ignores cancellation', async action => {
    vi.useFakeTimers();
    const { tab } = fixture();
    const delayed = deferred<number>();
    const first = tab(true, vi.fn(() => delayed.promise));
    const next = tab(true, vi.fn(async () => 81));
    first.resume();
    next.resume();
    await vi.advanceTimersByTimeAsync(550);
    expect(first.state()?.status).toBe('checking');
    expect(next.state()?.status).toBe('standby');

    if (action === 'hide') first.visible(false);
    else if (action === 'pagehide') first.pagehide();
    else first.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(next.state()).toMatchObject({ status: 'owner', lastSeq: 81 });
    delayed.resolve(7);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.state()).toBeNull();
    expect(next.sequence).toHaveBeenCalledOnce();
    next.stop();
  });

  it('lets the next tab acquire after a failed sequence read without promoting the first tab', async () => {
    vi.useFakeTimers();
    const { tab } = fixture();
    const first = tab(true, vi.fn(async () => { throw new Error('read failed'); }));
    const next = tab(true);
    first.resume();
    next.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.state()).toBeNull();
    expect(next.state()).toMatchObject({ status: 'owner', lastSeq: 4 });
    next.stop();
  });

  it('preserves server-ordered fallback when browser lock access is denied', async () => {
    vi.useFakeTimers();
    const locks = { request: vi.fn(async () => { throw new Error('lock unavailable'); }) } as unknown as LockManager;
    const update = vi.fn();
    const sequence = vi.fn();
    const lease = startDriverGpsLease(locks, 12, () => true, update, sequence);
    lease.resume();
    await vi.advanceTimersByTimeAsync(10);
    expect(sequence).not.toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'owner' }));
    lease.stop();
  });

  it('checks the server sequence when Web Locks is absent and bounds failures', async () => {
    vi.useFakeTimers();
    const update = vi.fn();
    const sequence = vi.fn(async () => 18);
    const lease = startDriverGpsLease(undefined, 12, () => true, update, sequence);
    lease.resume();
    await vi.advanceTimersByTimeAsync(10);
    expect(sequence).toHaveBeenCalledOnce();
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'owner', lastSeq: 18 }));
    lease.stop();

    const slowUpdate = vi.fn();
    const hung = startDriverGpsLease(undefined, 12, () => true, slowUpdate, () => new Promise<number | null>(() => {}));
    hung.resume();
    expect(slowUpdate).toHaveBeenLastCalledWith({ id: 12, status: 'checking' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(slowUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'owner' }));
    hung.stop();
  });

  it('stops instead of staying in checking when getSequence returns null under a lock', async () => {
    vi.useFakeTimers();
    const { tab } = fixture();
    const a = tab(true, vi.fn(async () => null));
    a.resume();
    await vi.advanceTimersByTimeAsync(10);
    expect(a.sequence).toHaveBeenCalledOnce();
    expect(a.state()).toBeNull();
  });
});
