// How long a read (GET) may wait for an answer.
//
// Timeout hierarchy (outermost to innermost):
//   browser read budget  65 s  (this file)   must be longer than the proxy's answer, so a slow answer arrives as
//                                             the proxy's own 503 with a Retry-After, not as a browser timeout
//   proxy upstream       50 s  (client/api/proxy.js, CAMPUSBUS_UPSTREAM_TIMEOUT_MS, clamped to 1-55 s)
//   function maxDuration 60 s  (client/vercel.json)
//   Render cold start   ~28 s  (measured 2026-12-11, first request after ~21 minutes idle)
//
// Only idempotent reads are bounded. A timed-out write may already have reached the server, so writes are never
// aborted or retried by this helper.

/** The proxy gives up on Render after this long (client/api/proxy.js). Keep in step with that file. */
export const PROXY_UPSTREAM_BUDGET_MS = 50_000;
export const READ_TIMEOUT_MS = 65_000;

let activeReadTimeoutMs = READ_TIMEOUT_MS;

/** Test-only: scale the budget down so timing tests run quickly. Pass null to restore the default. */
export function overrideReadTimeoutForTests(ms: number | null): void {
  activeReadTimeoutMs = ms ?? READ_TIMEOUT_MS;
}

export function currentReadTimeoutMs(): number {
  return activeReadTimeoutMs;
}

/** Signal that aborts when either the caller's signal aborts or the read budget elapses. */
export function readSignal(parent?: AbortSignal, timeoutMs: number = activeReadTimeoutMs): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

/** True when the abort came from the read budget rather than from the caller cancelling the request. */
export function isReadTimeout(err: unknown, parent?: AbortSignal): boolean {
  if (parent?.aborted) return false;
  return err instanceof DOMException && err.name === 'TimeoutError';
}
