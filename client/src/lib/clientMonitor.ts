import { clientDiagnosticRouteArea } from '@campusbus/shared';
import { api, isDemoPath } from './api';

// Reports unexpected client errors so they appear in the server logs. A report carries only fixed fields: the event
// kind, the route area (for example "/driver", never an identifier or query string), the release revision, and the
// error class name from a short allowlist. No message text is sent, so nothing a page displays or a URL contains can
// reach the logs. Sending is best-effort and throttled. A failed report is dropped, never retried, and never reported
// itself.

const MIN_INTERVAL_MS = 10_000;
const MAX_PER_PAGE_VIEW = 20;
const NAMES = ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'] as const;

export type ReportKind = 'client_error' | 'unhandled_rejection';

let sentTotal = 0;
let sending = false;
const lastSentAt = new Map<ReportKind, number>();

function releaseRevision(): string {
  const meta = document.querySelector('meta[name="campusbus-revision"]');
  const value = meta?.getAttribute('content') ?? '';
  return /^(?:[0-9a-f]{7,40})$/.test(value) ? value : 'unknown';
}

/** Maps any thrown value to one of the allowlisted names. Messages are never read. */
export function errorNameOf(value: unknown): (typeof NAMES)[number] | 'other' {
  if (value instanceof Error) {
    return (NAMES as readonly string[]).includes(value.name) ? (value.name as (typeof NAMES)[number]) : 'other';
  }
  return 'other';
}

export function reportClientError(kind: ReportKind, errorName: string, now: number = Date.now()): boolean {
  // A report that is itself failing must not produce another report.
  if (isDemoPath() || sending) return false;
  if (sentTotal >= MAX_PER_PAGE_VIEW) return false;
  const last = lastSentAt.get(kind) ?? 0;
  if (now - last < MIN_INTERVAL_MS) return false;
  lastSentAt.set(kind, now);
  sentTotal += 1;
  sending = true;
  const name = (NAMES as readonly string[]).includes(errorName) ? errorName : 'other';
  // Signed-out visitors get 401 and nothing is logged.
  api('POST', '/api/client-events', {
    kind,
    route: clientDiagnosticRouteArea(window.location.pathname),
    errorName: name,
    revision: releaseRevision()
  })
    .catch(() => undefined)
    .finally(() => {
      sending = false;
    });
  return true;
}

/** Installs listeners for uncaught errors and unhandled promise rejections. Call once at startup. */
export function installClientErrorReporting(target: Window = window): void {
  target.addEventListener('error', (event) => {
    reportClientError('client_error', errorNameOf(event.error));
  });
  target.addEventListener('unhandledrejection', (event) => {
    reportClientError('unhandled_rejection', errorNameOf(event.reason));
  });
}
