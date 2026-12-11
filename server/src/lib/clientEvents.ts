import { z } from 'zod';

export { clientDiagnosticRouteArea as routeArea } from '@campusbus/shared';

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

export const clientEventSchema = z.strictObject({
  kind: z.enum(CLIENT_EVENT_KINDS),
  route: z.string().max(300),
  errorName: z.enum(CLIENT_ERROR_NAMES).optional(),
  revision: z.string().regex(/^(?:[0-9a-f]{7,40}|unknown)$/).optional()
});
export type ClientEvent = z.infer<typeof clientEventSchema>;
