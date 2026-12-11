import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { withTransaction } from '../db.js';
import { PASSWORD_MAX, burnPasswordTime, verifyPassword } from '../lib/passwords.js';
import { auditPlatform } from '../lib/audit.js';
import {
  clearSessionCookie,
  createSession,
  revokeAllUserSessions,
  revokeSessionByToken,
  setSessionCookie,
  sha256,
  SESSION_COOKIE
} from '../lib/sessions.js';
import { requirePlatform, requireRecentAuth, requireSession } from '../middleware/auth.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';
import type { LiveHub } from '../realtime/hub.js';
import type { RateLimits } from '../app.js';

const loginEmail = z.string().trim().toLowerCase().max(254);

function loginAccountKey(req: Request): string {
  return loginEmail.safeParse(req.body?.email).data ?? '';
}

const superAdminLoginSchema = z.strictObject({
  email: loginEmail,
  password: z.string().min(1).max(PASSWORD_MAX)
});

const passwordConfirmSchema = z.strictObject({
  password: z.string().min(1).max(PASSWORD_MAX)
});

const INVALID = 'Email or password is incorrect.';

/**
 * Platform routes. Every route here is mounted under /api/super-admin and is refused unless the
 * session is platform-scoped and an active grant exists. The router never trusts a role, scope or
 * flag from the request body. Those are derived from the session on the server.
 */
export function superAdminRouter(deps: { db: Db; config: Config; hub: LiveHub; limits: RateLimits }): Router {
  const { db, config, hub, limits } = deps;
  const router = Router();

  const loginPerIp = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginPerIp,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts from this network. Try again later.' } }
  });
  const sessionIssuePerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.sessionIssuePerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `platform-issue:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts for this account. Try again later.' } }
  });
  const loginPerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `platform-acct:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts. Try again later.' } }
  });
  const reauthPerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `platform-reauth:${req.user?.id ?? 'anon'}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed attempts. Try again later.' } }
  });

  // Sign-in for platform administration. It reuses the ordinary password check, then requires an
  // active grant and a non-temporary password before a platform-scoped session is issued.
  router.post('/login', loginPerIp, sessionIssuePerAccount, loginPerAccount, async (req, res) => {
    const body = parseBody(superAdminLoginSchema, req.body);
    const { rows } = await db.query<{
      id: number;
      email: string;
      full_name: string;
      role: string;
      password_hash: string;
      status: string;
      must_change_password: boolean;
      granted: boolean;
    }>(
      `SELECT u.id, u.email, u.full_name, u.role, u.password_hash, u.status, u.must_change_password,
              (pa.user_id IS NOT NULL) AS granted
         FROM users u
         LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.revoked_at IS NULL
        WHERE u.email = $1`,
      [body.email]
    );
    const found = rows[0];
    const ok = found ? await verifyPassword(body.password, found.password_hash) : (await burnPasswordTime(body.password), false);
    // An unknown email, a wrong password and a missing grant all return the same answer.
    if (!found || !ok || !found.granted || found.role !== 'admin') {
      throw fail(401, 'INVALID_CREDENTIALS', INVALID);
    }
    if (found.status !== 'active') throw fail(403, 'ACCOUNT_DISABLED', 'This account is disabled.');
    if (found.must_change_password) {
      throw fail(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password in the college dashboard first.');
    }
    const now = new Date();
    const session = await withTransaction(db, async (client) => {
      // Lock the account and re-check the grant, so a revocation that lands during password hashing wins.
      const { rows: [current] } = await client.query<{ status: string; granted: boolean }>(
        `SELECT u.status, (pa.user_id IS NOT NULL) AS granted
           FROM users u LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.revoked_at IS NULL
          WHERE u.id = $1 AND u.password_hash = $2 AND u.role = 'admin' FOR SHARE OF u`,
        [found.id, found.password_hash]
      );
      if (!current || !current.granted) throw fail(401, 'INVALID_CREDENTIALS', INVALID);
      if (current.status !== 'active') throw fail(403, 'ACCOUNT_DISABLED', 'This account is disabled.');
      const created = await createSession(client, found.id, config.sessionTtlMs, 'platform', now);
      await auditPlatform(client, found.id, 'platform.signed_in', 'user', found.id, {});
      return created;
    });
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.json({
      user: { id: found.id, email: found.email, fullName: found.full_name, role: found.role },
      scope: 'platform',
      csrfToken: session.csrfToken
    });
  });

  router.get('/overview', requirePlatform(), async (_req, res) => {
    // Platform-wide counts. These queries read the base tables deliberately, and only for platform sessions.
    const [counts, colleges, activity] = await Promise.all([
      db.query<{
        students: number;
        drivers: number;
        college_admins: number;
        buses_total: number;
        buses_active: number;
        trips_live: number;
        trips_completed: number;
        incidents_open: number;
      }>(
        `SELECT
           (SELECT count(*)::int FROM users WHERE role = 'student') AS students,
           (SELECT count(*)::int FROM users WHERE role = 'driver') AS drivers,
           (SELECT count(*)::int FROM users WHERE role = 'admin') AS college_admins,
           (SELECT count(*)::int FROM buses) AS buses_total,
           (SELECT count(*)::int FROM buses WHERE status = 'active') AS buses_active,
           (SELECT count(*)::int FROM trips WHERE status = 'active') AS trips_live,
           (SELECT count(*)::int FROM trips WHERE status = 'ended') AS trips_completed,
           (SELECT count(*)::int FROM incidents WHERE status = 'open') AS incidents_open`
      ),
      db.query<{ id: number; slug: string; name: string; created_at: Date }>(
        'SELECT id, slug, name, created_at FROM colleges ORDER BY created_at DESC, id DESC LIMIT 5'
      ),
      db.query<{ action: string; entity: string; created_at: Date; college_id: number | null }>(
        'SELECT action, entity, created_at, college_id FROM audit_events ORDER BY created_at DESC, id DESC LIMIT 10'
      )
    ]);
    res.json({
      counts: counts.rows[0],
      recentColleges: colleges.rows.map((c) => ({ id: c.id, slug: c.slug, name: c.name, createdAt: c.created_at })),
      recentActivity: activity.rows.map((a) => ({
        action: a.action,
        entity: a.entity,
        collegeId: a.college_id,
        at: a.created_at
      }))
    });
  });

  // Step-up: re-enter the password to refresh this session's recent-authentication window.
  router.post('/reauth', requirePlatform(), reauthPerAccount, async (req, res) => {
    const body = parseBody(passwordConfirmSchema, req.body);
    const me = req.user!;
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [me.id]);
    const current = rows[0];
    if (!current || !(await verifyPassword(body.password, current.password_hash))) {
      throw fail(401, 'INVALID_CREDENTIALS', 'The password is incorrect.');
    }
    await db.query('UPDATE sessions SET reauthenticated_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [me.sessionTokenHash]);
    await auditPlatform(db, me.id, 'platform.reauthenticated', 'user', me.id, {});
    res.status(204).end();
  });

  // Moves the same account from platform scope to college scope. The platform session is revoked
  // so that only one session is live, and a fresh college session replaces it.
  router.post('/switch-to-college', requirePlatform(), async (req, res) => {
    const me = req.user!;
    const session = await withTransaction(db, async (client) => {
      await revokeSessionByToken(client, req.cookies?.[SESSION_COOKIE] as string);
      const created = await createSession(client, me.id, config.sessionTtlMs, 'college');
      await auditPlatform(client, me.id, 'platform.switched_to_college', 'user', me.id, {});
      return created;
    });
    hub.disconnectSession(me.sessionTokenHash);
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.json({
      user: { id: me.id, email: me.email, fullName: me.fullName, role: me.role },
      scope: 'college',
      csrfToken: session.csrfToken
    });
  });

  // Sensitive: signs out every session for this account, including other devices. Requires recent re-entry.
  router.post('/sessions/revoke-all', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const me = req.user!;
    const revoked = await withTransaction(db, async (client) => {
      const count = await revokeAllUserSessions(client, me.id);
      await auditPlatform(client, me.id, 'platform.sessions_revoked', 'user', me.id, { revokedSessions: count });
      return count;
    });
    hub.disconnectUser(me.id);
    clearSessionCookie(res, config.cookieSecure);
    res.json({ revokedSessions: revoked });
  });

  // Account-level sign-out works for either scope.
  router.post('/logout', requireSession(), async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) await revokeSessionByToken(db, token);
    hub.disconnectSession(sha256(token ?? ''));
    clearSessionCookie(res, config.cookieSecure);
    res.status(204).end();
  });

  return router;
}
