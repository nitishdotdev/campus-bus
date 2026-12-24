import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStudentFleetRefresh } from './studentFleetRefresh';

function fixture() {
  const calls: Array<{ signal: AbortSignal; resolve: (value: string) => void; reject: (error: Error) => void }> = [];
  const read = (signal: AbortSignal) => new Promise<string>((resolve, reject) => calls.push({ signal, resolve, reject }));
  const success = vi.fn<(data: string) => void>();
  const failure = vi.fn<(error: Error) => void>();
  const fleet = createStudentFleetRefresh(read, success, failure, 18_000);
  const call = (index: number) => {
    const entry = calls[index];
    if (!entry) throw new Error(`No fleet read at index ${index}.`);
    return entry;
  };
  return { call, calls, success, failure, fleet };
}

afterEach(() => vi.useRealTimers());

describe('student fleet refresh', () => {
  it('lets a scheduled read pass a slow one and cannot conceal the newer failure with a late success', async () => {
    vi.useFakeTimers();
    const { call, calls, success, failure, fleet } = fixture();
    fleet.refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    fleet.refresh();
    expect(calls.map(call => call.signal.aborted)).toEqual([false, false]);
    const unavailable = new Error('Unavailable');
    call(1).reject(unavailable);
    await vi.advanceTimersByTimeAsync(0);
    call(0).resolve('older transport snapshot');
    await vi.advanceTimersByTimeAsync(0);
    expect(failure).toHaveBeenCalledExactlyOnceWith(unavailable);
    expect(success).not.toHaveBeenCalled();
    fleet.stop();
  });

  it('bounds a hung read and recovers through a later successful retry', async () => {
    vi.useFakeTimers();
    const { call, success, failure, fleet } = fixture();
    fleet.refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    fleet.refresh();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(call(0).signal.aborted).toBe(false);
    expect(failure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(call(0).signal.reason).toMatchObject({ name: 'TimeoutError' });
    expect(failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'TimeoutError' }));
    call(1).resolve('fresh');
    call(0).resolve('late timed-out read');
    await vi.advanceTimersByTimeAsync(0);
    expect(success).toHaveBeenCalledExactlyOnceWith('fresh');
    expect(failure).toHaveBeenCalledTimes(1);
    fleet.stop();
  });

  it('does not downgrade newer data if a superseded read fails', async () => {
    vi.useFakeTimers();
    const { call, success, failure, fleet } = fixture();
    fleet.refresh();
    fleet.refresh();
    call(1).resolve('newer');
    call(0).reject(new Error('out of date'));
    await vi.advanceTimersByTimeAsync(0);
    expect(success).toHaveBeenCalledExactlyOnceWith('newer');
    expect(failure).not.toHaveBeenCalled();
    fleet.stop();
  });

  it('coalesces assignment events and cancels all pending work on navigation', async () => {
    vi.useFakeTimers();
    const { call, calls, success, failure, fleet } = fixture();
    fleet.refresh();
    fleet.invalidate();
    fleet.invalidate();
    expect(calls).toHaveLength(1);
    call(0).resolve('initial');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    fleet.invalidate();
    fleet.refresh();
    fleet.refresh();
    expect(calls).toHaveLength(4);
    expect(call(1).signal.aborted).toBe(true);
    expect(call(2).signal.aborted).toBe(false);
    expect(call(3).signal.aborted).toBe(false);
    fleet.invalidate();
    fleet.stop();
    call(1).reject(new Error('cancelled'));
    call(2).resolve('navigation');
    call(3).resolve('navigation');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(4);
    expect(calls.every(call => call.signal.aborted || call === calls[0])).toBe(true);
    expect(success).toHaveBeenCalledExactlyOnceWith('initial');
    expect(failure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
