import { z } from 'zod';

// Client error reports carry no free text. Every field is drawn from a fixed list, so nothing a page displays,
// logs or puts in a URL can reach the server logs. That is safer than trying to scrub arbitrary strings.

export const CLIENT_EVENT_KINDS = [
  'client_error',
  'unhandled_rejection',
  'api_failure',
  'socket_disconnect',
  'stale_telemetry',
  'revision_mismatch'
] as const;
export type ClientEventKind = (typeof CLIENT_EVENT_KINDS)[number];

/** Error classes the client may name. Anything else is reported as "other". */
export const CLIENT_ERROR_NAMES = ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'other'] as const;

/** Top-level areas a route may report. Identifiers below the area are never kept. */
export const CLIENT_ROUTE_AREAS = ['signin', 'signup', 'choose-role', 'change-password', 'student', 'driver', 'admin'] as const;

export const clientEventSchema = z.strictObject({
  kind: z.enum(CLIENT_EVENT_KINDS),
  route: z.string().max(300),
  errorName: z.enum(CLIENT_ERROR_NAMES).optional(),
  revision: z.string().regex(/^(?:[0-9a-f]{7,40}|unknown)$/).optional()
});
export type ClientEvent = z.infer<typeof clientEventSchema>;

/** The allowlisted area of a route path, or "other". Query strings, fragments and path identifiers are dropped. */
export function routeArea(raw: string): string {
  const path = raw.split(/[?#]/, 1)[0] ?? '';
  const first = path.split('/').filter(Boolean)[0] ?? '';
  if (first === '') return '/';
  return (CLIENT_ROUTE_AREAS as readonly string[]).includes(first) ? `/${first}` : '/other';
}
