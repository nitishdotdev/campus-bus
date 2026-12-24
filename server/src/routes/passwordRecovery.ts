import { parseCookie } from 'cookie';
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import { PASSWORD_MAX, PASSWORD_MIN } from '../lib/passwords.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';
import { loginEmail } from '../middleware/passwordLogin.js';
import type { LiveHub } from '../realtime/hub.js';
import { requireAccountMail } from '../services/accountLinks.js';
import { sendAccountEmail } from '../services/accountMail.js';
import { issueRecovery, RESET_TTL_MS, resetRecoveredPassword, verifyRecovery } from '../services/passwordRecovery.js';

const role = z.enum(['student', 'driver']);
const start = z.strictObject({ email: loginEmail.pipe(z.email()), role });
const verify = start.extend({ code: z.string().regex(/^\d{6}$/) });
const reset = z.strictObject({ role, newPassword: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX) });
const cookieName = 'cb_password_reset';
// Isolated fallback strictly for local dev/test when PASSWORD_RECOVERY_KEY is unset.
// Production fails closed with 503 rather than reusing API_PROXY_SECRET or mail provider keys.
const devFallbackRecoveryKey = randomBytes(32).toString('hex');

function requireRecoveryKey(config: Config): string {
  if (config.passwordRecoveryKey) return config.passwordRecoveryKey;
  if (config.env === 'production') {
    throw fail(503, 'PASSWORD_RECOVERY_NOT_CONFIGURED', 'Password recovery is temporarily unavailable.');
  }
  return devFallbackRecoveryKey;
}

export function passwordRecoveryRouter(db: Db, config: Config, hub: LiveHub) {
  const router = Router();
  const cookie = { path: '/api/auth/password-recovery', httpOnly: true, secure: config.cookieSecure, sameSite: 'strict' as const };
  const budget = (limit: number) => rateLimit({
    windowMs: 15 * 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    message: { error: { code: 'RATE_LIMITED', message: 'Too many recovery requests. Try again later.' } }
  });
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    if (!req.is('application/json')) return next(fail(415, 'JSON_REQUIRED', 'A JSON request is required.'));
    next();
  });

  router.post('/start', budget(20), async (req, res) => {
    const input = parseBody(start, req.body);
    const mail = requireAccountMail(config);
    const key = requireRecoveryKey(config);
    const delivery = await issueRecovery(db, key, input.email, input.role);
    res.clearCookie(cookieName, cookie);
    // Deliberately respond before making an external request so provider latency and failures do
    // not reveal whether an account exists. All callers get the same response and timer.
    res.status(202).json({ resendAfterSeconds: 60 });
    if (delivery) void sendAccountEmail(mail, delivery.email, 'Your CampusBus password recovery code',
      `Your CampusBus password recovery code is ${delivery.code}. It expires in 10 minutes. If you did not ask to reset your password, ignore this email.`)
      .then((ok) => { if (!ok) logger.warn('password recovery code delivery failed'); });
  });
  router.post('/verify', budget(50), async (req, res) => {
    const input = parseBody(verify, req.body);
    requireAccountMail(config);
    const key = requireRecoveryKey(config);
    const token = await verifyRecovery(db, key, input.email, input.role, input.code);
    if (!token) throw fail(400, 'INVALID_RECOVERY_CODE', 'That code is invalid or expired. Check it or request a new code.');
    res.cookie(cookieName, token, { ...cookie, maxAge: RESET_TTL_MS });
    res.status(204).end();
  });
  router.post('/reset', budget(20), async (req, res) => {
    const input = parseBody(reset, req.body);
    const mail = requireAccountMail(config);
    const token: unknown = parseCookie(req.headers.cookie ?? '')[cookieName];
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw fail(400, 'INVALID_RESET_AUTHORIZATION', 'Your reset session has expired. Request a new code.');
    }
    const result = await resetRecoveredPassword(db, token, input.role, input.newPassword);
    if (!result) throw fail(400, 'INVALID_RESET_AUTHORIZATION', 'Your reset session has expired. Request a new code.');
    hub.disconnectUser(result.userId);
    res.clearCookie(cookieName, cookie);
    res.status(204).end();
    void sendAccountEmail(mail, result.email, 'Your CampusBus password was changed',
      'Your CampusBus password was changed and previous sessions were signed out. If you did not make this change, contact your campus transport office immediately.')
      .then((ok) => { if (!ok) logger.warn('password recovery confirmation delivery failed'); });
  });
  return router;
}
