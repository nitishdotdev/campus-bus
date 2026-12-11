import { describe, expect, it } from 'vitest';
import { isReadTimeout, readSignal, READ_TIMEOUT_MS } from '../../client/src/lib/requestTimeout';

// Regression: a stalled read left the driver dashboard on "Loading" with no recovery action.
// Reads must abort after a bounded budget, and a caller's own cancellation must not look like a timeout.
describe('client read timeout', () => {
  it('aborts a read once its budget elapses, reported as a timeout', async () => {
    const signal = readSignal(undefined, 30);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    expect(signal.aborted).toBe(true);
    expect(isReadTimeout(signal.reason)).toBe(true);
  });

  it('propagates the caller cancelling, and does not report that as a timeout', async () => {
    const caller = new AbortController();
    const signal = readSignal(caller.signal, 10_000);
    caller.abort();
    expect(signal.aborted).toBe(true);
    expect(isReadTimeout(signal.reason, caller.signal)).toBe(false);
  });

  it('uses a budget well under the proxy upstream budget, so the browser gives up first', () => {
    expect(READ_TIMEOUT_MS).toBeGreaterThan(0);
    expect(READ_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });
});
