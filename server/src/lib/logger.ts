import pino from 'pino';

// Never log cookies, authorization headers, request bodies or GPS coordinates.
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-campusbus-proxy-key"]',
      'ticket',
      '*.ticket',
      'password',
      '*.password',
      '*.password_hash',
      // Platform MFA: challenges, codes, enrollment secrets and codes, and recovery codes.
      'challenge',
      '*.challenge',
      'code',
      '*.code',
      'enrollmentToken',
      '*.enrollmentToken',
      'manualKey',
      '*.manualKey',
      'otpauthUri',
      '*.otpauthUri',
      'recoveryCodes',
      '*.recoveryCodes'
    ],
    censor: '[redacted]'
  }
});
