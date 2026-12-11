import { z } from 'zod';

// Client error reports reach the server only for signed-in users. Each report is reduced to a fixed vocabulary
// before it is logged: no emails, no long tokens, no coordinates, and no query strings that could carry tickets.

export const CLIENT_EVENT_KINDS = [
  'client_error',
  'unhandled_rejection',
  'api_failure',
  'socket_disconnect',
  'stale_telemetry',
  'revision_mismatch'
] as const;
export type ClientEventKind = (typeof CLIENT_EVENT_KINDS)[number];

export const clientEventSchema = z.strictObject({
  kind: z.enum(CLIENT_EVENT_KINDS),
  route: z.string().max(300),
  message: z.string().max(1000).optional(),
  revision: z.string().regex(/^(?:[0-9a-f]{7,40}|unknown)$/).optional()
});
export type ClientEvent = z.infer<typeof clientEventSchema>;

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const LONG_TOKEN = /[A-Za-z0-9_-]{32,}/g;
/** Decimal numbers with three or more fractional digits: precise GPS coordinates and similar. */
const PRECISE_NUMBER = /-?\d{1,3}\.\d{3,}/g;
const MAX_MESSAGE = 200;

export function scrubMessage(raw: string): string {
  return raw
    .replace(EMAIL, '[email]')
    .replace(LONG_TOKEN, '[token]')
    .replace(PRECISE_NUMBER, '[number]')
    .slice(0, MAX_MESSAGE);
}

const SAFE_PATH = /^\/[A-Za-z0-9/_-]{0,119}$/;

/** The path only. Query strings and fragments are dropped, and anything with unexpected characters is replaced. */
export function safeRoute(raw: string): string {
  const path = raw.split(/[?#]/, 1)[0] ?? '';
  return SAFE_PATH.test(path) ? path : '/[other]';
}
