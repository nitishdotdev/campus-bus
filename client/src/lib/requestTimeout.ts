// Bounds how long a read may wait. Cold-started hosts and stalled mobile connections can leave a fetch pending
// for a long time; without a bound the page keeps showing "Loading" with nothing the person can do.
// Only idempotent reads are bounded here. A timed-out write might still have reached the server, so writes keep
// their existing behaviour and are never retried or aborted by this helper.

export const READ_TIMEOUT_MS = 20_000;

/** Signal that aborts when either the caller's signal aborts or the read budget elapses. */
export function readSignal(parent?: AbortSignal, timeoutMs: number = READ_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

/** True when the abort came from the read budget rather than from the caller cancelling the request. */
export function isReadTimeout(err: unknown, parent?: AbortSignal): boolean {
  if (parent?.aborted) return false;
  return err instanceof DOMException && err.name === 'TimeoutError';
}
