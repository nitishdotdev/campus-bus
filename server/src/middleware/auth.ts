import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@campusbus/shared';
import type { Db } from '../db.js';
import { csrfMatches, findSession, SESSION_COOKIE } from '../lib/sessions.js';
import { fail } from '../lib/http.js';

export interface AuthUser {
  id: number;
  collegeId: number;
  email: string;
  fullName: string;
  role: Role;
  mustChangePassword: boolean;
  sessionTokenHash: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
    csrfToken?: string;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Attaches req.user when a valid, unexpired, unrevoked session cookie is present. */
export function loadSession(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return next();
    const s = await findSession(db, token);
    if (s && s.userStatus === 'active') {
      req.user = {
        id: s.userId,
        collegeId: s.collegeId,
        email: s.email,
        fullName: s.fullName,
        role: s.role,
        mustChangePassword: s.mustChangePassword,
        sessionTokenHash: s.tokenHash
      };
      req.csrfToken = s.csrfToken;
    }
    next();
  };
}

/**
 * CSRF defence for a cookie-based JSON API. Three layers: the session cookie is
 * SameSite=Strict; any browser Origin must be on the allowlist; and every state-changing
 * request made with a session must echo the synchroniser token in X-CSRF-Token.
 */
export function csrfGuard(allowedOrigins: ReadonlySet<string>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      return next(fail(403, 'FORBIDDEN_ORIGIN', 'Cross-origin request blocked.'));
    }
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.user && !csrfMatches(req.get('x-csrf-token'), req.csrfToken ?? '')) {
      return next(fail(403, 'CSRF_FAILED', 'Security token missing or invalid. Reload the page and try again.'));
    }
    next();
  };
}

export function requireAuth(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(fail(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
    if (roles.length > 0 && !roles.includes(req.user.role)) {
      return next(fail(403, 'FORBIDDEN', 'You do not have access to this resource.'));
    }
    next();
  };
}

/** Paths a user may call while a temporary password must still be changed. */
export const PASSWORD_CHANGE_PATHS: ReadonlySet<string> = new Set(['/auth/me', '/auth/logout', '/auth/change-password']);

/**
 * Blocks every API call except sign-out and the password change itself while the
 * signed-in account still holds a temporary password. Mounted under /api, so req.path
 * is relative to /api.
 */
export function passwordChangeGate() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.user?.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(req.path)) {
      return next(fail(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password to continue.'));
    }
    next();
  };
}
