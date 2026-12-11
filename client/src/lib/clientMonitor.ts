import { api } from './api';

// Reports unexpected client errors to the server so they appear in the server logs. Reports carry the route path
// and the release revision only. The server scrubs messages before logging them. Sending is best-effort and throttled,
// so a broken page cannot flood the logs.

const MIN_INTERVAL_MS = 10_000;
const MAX_PER_PAGE_VIEW = 20;

type Kind = 'client_error' | 'unhandled_rejection';

let sentTotal = 0;
const lastSentAt = new Map<Kind, number>();

function releaseRevision(): string {
  const meta = document.querySelector('meta[name="campusbus-revision"]');
  return meta?.getAttribute('content') || 'unknown';
}

export function reportClientError(kind: Kind, message: string, now: number = Date.now()): boolean {
  if (sentTotal >= MAX_PER_PAGE_VIEW) return false;
  const last = lastSentAt.get(kind) ?? 0;
  if (now - last < MIN_INTERVAL_MS) return false;
  lastSentAt.set(kind, now);
  sentTotal += 1;
  // Signed-out visitors get 401 and nothing is logged. A failed report is dropped, not retried.
  api('POST', '/api/client-events', {
    kind,
    route: window.location.pathname,
    message: message.slice(0, 1000),
    revision: releaseRevision()
  }).catch(() => undefined);
  return true;
}

/** Installs listeners for uncaught errors and unhandled promise rejections. Call once at startup. */
export function installClientErrorReporting(target: Window = window): void {
  target.addEventListener('error', (event) => {
    reportClientError('client_error', event.message || 'Uncaught error');
  });
  target.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    reportClientError('unhandled_rejection', reason instanceof Error ? reason.message : String(reason));
  });
}
