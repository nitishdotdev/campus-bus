import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { RateLimits } from '../app.js';
import type { Config } from '../config.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';

export const loginEmail = z.string().trim().toLowerCase().max(254);

function loginAccountKey(req: Request): string {
  return loginEmail.safeParse(req.body?.email).data ?? '';
}

/** Share one password attempt budget across both entry points. */
export function passwordLoginLimits(config: Config, limits: RateLimits) {
  // Failed attempts are counted per account, so guessing one password is capped
  // no matter how many IPs are used. Successful logins do not count against the cap.
  const loginPerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `acct:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts. Try again later.' } }
  });
  // Every attempt counts, successful or not, so one account cannot be used to mint sessions faster
  // than a person could sign in on several devices.
  const sessionIssuePerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.sessionIssuePerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `issue:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts for this account. Try again later.' } }
  });
  const loginPerIp = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginPerIp,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts from this network. Try again later.' } }
  });
  return [loginPerIp, sessionIssuePerAccount, loginPerAccount];
}

/** Additional stricter attempt cap for platform super-admin login without splitting shared failure budgets. */
export function platformLoginSessionLimit(limits: RateLimits) {
  return rateLimit({
    windowMs: limits.windowMs,
    limit: Math.min(limits.sessionIssuePerAccount, 20),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `platform-issue:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts for this account. Try again later.' } }
  });
}
