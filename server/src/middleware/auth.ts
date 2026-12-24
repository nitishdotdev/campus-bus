import { parseCookie } from 'cookie';
import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@campusbus/shared';
import type { Db } from '../db.js';
import { csrfMatches, findSession, SESSION_COOKIE, type SessionRecord, type SessionScope } from '../lib/sessions.js';
import { fail } from '../lib/http.js';

export interface AuthUser {
  id: number;
  /** The account's college. Always set: college_id is NOT NULL. Platform authority never depends on it. */
  collegeId: number;
  email: string;
  fullName: string;
  role: Role;
  mustChangePassword: boolean;
  sessionTokenHash: string;
  scope: SessionScope;
  /** Derived per request from platform_admins. Never taken from the client. */
  platformGranted: boolean;
  /** The college's lifecycle status, read per request. Platform sessions do not depend on it. */
  collegeStatus: 'active' | 'suspended' | 'archived';
  reauthenticatedAt: Date | null;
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
  return loadSessionVia((token) => findSession(db, token));
}

/** Session resolution is an explicit capability, never a platform pool in a tenant app. */
export function loadSessionVia(resolve: (token: string) => Promise<SessionRecord | null>, boundary?: { scope: SessionScope; collegeId?: number }) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = parseCookie(req.headers.cookie ?? '')[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return next();
    const s = await resolve(token);
    if (s && boundary && (s.scope !== boundary.scope || (boundary.collegeId !== undefined && s.collegeId !== boundary.collegeId))) {
      return next(fail(403, 'FORBIDDEN_SCOPE', 'The session is not valid for this request boundary.'));
    }
    if (s && s.userStatus === 'active') {
      req.user = {
        id: s.userId,
        collegeId: s.collegeId,
        email: s.email,
        fullName: s.fullName,
        role: s.role,
        mustChangePassword: s.mustChangePassword,
        sessionTokenHash: s.tokenHash,
        scope: s.scope,
        platformGranted: s.platformGranted,
        collegeStatus: s.collegeStatus,
        reauthenticatedAt: s.reauthenticatedAt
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
    // Also reject cross-site form submissions when a browser omits Origin,
    // including unauthenticated login and recovery attempts.
    if (req.get('sec-fetch-site') === 'cross-site') {
      return next(fail(403, 'FORBIDDEN_ORIGIN', 'Cross-site request blocked.'));
    }
    if (req.user && !csrfMatches(req.get('x-csrf-token'), req.csrfToken ?? '')) {
      return next(fail(403, 'CSRF_FAILED', 'Security token missing or invalid. Reload the page and try again.'));
    }
    next();
  };
}

/** Any valid session, whatever its scope. Use only for account-level routes (sign-out, own profile, password). */
export function requireSession() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(fail(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
    next();
  };
}

/**
 * College-scoped access. Only a college session passes, and the optional roles narrow it further.
 * A platform session is refused here even for an administrator, so platform authority never
 * reaches tenant endpoints implicitly. A college session always carries a college ID.
 */
export function requireAuth(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(fail(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
    if (req.user.scope !== 'college') {
      return next(fail(403, 'FORBIDDEN_SCOPE', 'Use the college dashboard for this action.'));
    }
    // A suspended or archived college closes its college sessions. Platform sessions are unaffected.
    if (req.user.collegeStatus !== 'active') {
      const blocked = req.user.collegeStatus === 'archived'
        ? { code: 'COLLEGE_ARCHIVED', message: 'This college has been archived. Its CampusBus access is closed.' }
        : { code: 'COLLEGE_SUSPENDED', message: 'CampusBus access for this college is suspended. Contact the platform operator.' };
      return next(fail(403, blocked.code, blocked.message));
    }
    if (roles.length > 0 && !roles.includes(req.user.role)) {
      return next(fail(403, 'FORBIDDEN', 'You do not have access to this resource.'));
    }
    next();
  };
}

/**
 * Platform access. Requires a platform-scoped session AND an active, unrevoked platform grant on an
 * active administrator. Both are read on every request, so revocation takes effect immediately.
 * There is no bypass: a college session is refused even when its account holds a grant.
 */
export function requirePlatform() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(fail(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
    if (req.user.scope !== 'platform') {
      return next(fail(403, 'FORBIDDEN_SCOPE', 'Sign in through the Super Admin login to continue.'));
    }
    if (!req.user.platformGranted) {
      return next(fail(403, 'PLATFORM_ACCESS_REVOKED', 'Platform access is not active for this account.'));
    }
    next();
  };
}

export const RECENT_AUTH_MS = 5 * 60_000;

/** Step-up: the session must have re-entered its password within the given window. */
export function requireRecentAuth(maxAgeMs: number = RECENT_AUTH_MS, now: () => number = Date.now) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const at = req.user?.reauthenticatedAt?.getTime() ?? 0;
    if (!at || now() - at > maxAgeMs) {
      return next(fail(403, 'REAUTH_REQUIRED', 'Confirm your password to continue.'));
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
