import pino from 'pino';

// Never log cookies, authorization headers, request bodies or GPS coordinates.
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-campusbus-proxy-key"]', 'ticket', '*.ticket', 'password', '*.password', '*.password_hash'],
    censor: '[redacted]'
  }
});

/** Keep customer input, location, DSNs and raw stack text out of operational logs. */
export function faultCategory(error: unknown): 'connectivity' | 'timeout' | 'database' | 'unexpected' {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (typeof code !== 'string') return 'unexpected';
  if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code) || /^08[A-Z0-9]{3}$/.test(code)) return 'connectivity';
  if (code === 'ETIMEDOUT' || code === '57014') return 'timeout';
  return /^[A-Z0-9]{5}$/.test(code) ? 'database' : 'unexpected';
}
