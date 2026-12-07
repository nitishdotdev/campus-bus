import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { ROLES } from '@campusbus/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { collegeDb, withTransaction } from '../db.js';
import { PASSWORD_MAX, PASSWORD_MIN, burnPasswordTime, hashPassword, verifyPassword } from '../lib/passwords.js';
import { audit } from '../lib/audit.js';
import { clearSessionCookie, createSession, revokeAllUserSessions, revokeSessionByToken, setSessionCookie, sha256, SESSION_COOKIE } from '../lib/sessions.js';
import { requireAuth } from '../middleware/auth.js';
import { issueSocketTicket } from '../lib/socketTickets.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';
import type { LiveHub } from '../realtime/hub.js';
import type { RateLimits } from '../app.js';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

const signupSchema = z.strictObject({
  email,
  fullName: z.string().trim().min(1).max(120),
  invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX)
});

const loginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254),
  password: z.string().min(1).max(PASSWORD_MAX),
  role: z.enum(ROLES)
});

const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
  newPassword: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX)
});

interface PublicUser {
  id: number;
  email: string;
  fullName: string;
  role: string;
}

export function authRouter(deps: { db: Db; config: Config; hub: LiveHub; limits: RateLimits }): Router {
  const { db, config, hub, limits } = deps;
  const router = Router();

  // Failed attempts are counted per account, so guessing one password is capped
  // no matter how many IPs are used. Successful logins do not count against the cap.
  const loginPerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `acct:${(typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '')}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts. Try again later.' } }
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
  // Wrong current-password attempts are counted per account, like sign-in.
  const changePasswordFailures = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `pwchg:${req.user?.id ?? 'anon'}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed attempts. Try again later.' } }
  });
  const signupPerIp = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.signupPerIp,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-up attempts. Try again later.' } }
  });

  const socketTicketsPerUser = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `socket:${req.user!.id}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many live connection attempts. Try again shortly.' } }
  });

  router.post('/socket-ticket', requireAuth(), socketTicketsPerUser, async (req, res) => {
    const origin = req.get('origin');
    if (!origin) throw fail(403, 'FORBIDDEN_ORIGIN', 'A browser origin is required.');
    const ticket = await issueSocketTicket(db, req.user!.sessionTokenHash, origin);
    if (!ticket) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    res.status(201).json({ ticket });
  });

  router.post('/signup', signupPerIp, async (req, res) => {
    const body = parseBody(signupSchema, req.body);
    if (!body.invitation && config.env === 'production') {
      throw fail(400, 'INVITATION_REQUIRED', 'Ask your college administrator for a student invitation.');
    }
    const passwordHash = await hashPassword(body.password);
    const { user, session } = await withTransaction(db, async (client) => {
      let collegeId: number | null = null;
      if (body.invitation) {
        const { rows } = await client.query<{ college_id: number }>(
          `DELETE FROM student_invitations
           WHERE token_hash = $1 AND email = $2 AND expires_at > now()
           RETURNING college_id`,
          [sha256(body.invitation), body.email]
        );
        collegeId = rows[0]?.college_id ?? null;
        if (collegeId === null) throw fail(400, 'INVALID_INVITATION', 'This invitation is invalid or has expired.');
      }
      const { rows } = await client.query<PublicUser>(
        `INSERT INTO users (email, full_name, role, password_hash, college_id)
         VALUES ($1, $2, 'student', $3, COALESCE($4, campus_tenant.write_college_id()))
         RETURNING id, email, full_name AS "fullName", role`,
        [body.email, body.fullName, passwordHash, collegeId]
      ).catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
        throw err;
      });
      const user = rows[0]!;
      return { user, session: await createSession(client, user.id, config.sessionTtlMs) };
    });
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.status(201).json({ user, csrfToken: session.csrfToken });
  });

  router.post('/login', loginPerIp, loginPerAccount, async (req, res) => {
    const body = parseBody(loginSchema, req.body);
    const { rows } = await db.query<{
      id: number;
      email: string;
      full_name: string;
      role: string;
      password_hash: string;
    }>('SELECT id, email, full_name, role, password_hash FROM users WHERE email = $1', [body.email]);
    const found = rows[0];
    const ok = found ? await verifyPassword(body.password, found.password_hash) : (await burnPasswordTime(body.password), false);
    if (!found || !ok || found.role !== body.role) {
      throw fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect for this sign-in role.');
    }
    // Serialize issuance with account updates, without holding the lock during password hashing.
    const { session, mustChangePassword } = await withTransaction(db, async (client) => {
      const { rows: [current] } = await client.query<{ status: string; must_change_password: boolean }>(
        'SELECT status, must_change_password FROM users WHERE id = $1 AND role = $2 AND password_hash = $3 FOR UPDATE',
        [found.id, body.role, found.password_hash]
      );
      if (!current) throw fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect for this sign-in role.');
      if (current.status !== 'active') {
        throw fail(403, 'ACCOUNT_DISABLED', 'This account is disabled. Contact the transport office.');
      }
      let ttl = config.sessionTtlMs;
      if (current.must_change_password) {
        // Claim once under the account lock. A failed transaction does not burn the credential.
        const claimed = await client.query<{ remaining_ms: number }>(
          `UPDATE users SET temporary_password_claimed_at = clock_timestamp()
           WHERE id = $1 AND temporary_password_claimed_at IS NULL
             AND temporary_password_expires_at > clock_timestamp()
           RETURNING floor(extract(epoch FROM (temporary_password_expires_at - clock_timestamp())) * 1000)::int AS remaining_ms`,
          [found.id]
        );
        const remaining = claimed.rows[0]?.remaining_ms ?? 0;
        if (remaining <= 0) throw fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect for this sign-in role.');
        ttl = Math.min(ttl, remaining);
      }
      const session = await createSession(client, found.id, ttl);
      return { session, mustChangePassword: current.must_change_password };
    });
    setSessionCookie(res, session.token, config.cookieSecure, Math.max(0, session.expiresAt.getTime() - Date.now()));
    res.json({
      user: { id: found.id, email: found.email, fullName: found.full_name, role: found.role },
      mustChangePassword,
      csrfToken: session.csrfToken
    });
  });

  router.get('/me', requireAuth(), (req, res) => {
    const u = req.user!;
    res.json({
      user: { id: u.id, email: u.email, fullName: u.fullName, role: u.role },
      mustChangePassword: u.mustChangePassword,
      csrfToken: req.csrfToken
    });
  });

  // Required after an administrator issues a temporary password, and available to any
  // signed-in user. Every session for the account is revoked, then a fresh session is
  // issued to the caller, so a stolen session cannot survive the change.
  router.post('/change-password', requireAuth(), changePasswordFailures, async (req, res) => {
    const body = parseBody(changePasswordSchema, req.body);
    const me = req.user!;
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [me.id]);
    const current = rows[0];
    if (!current) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    if (!(await verifyPassword(body.currentPassword, current.password_hash))) {
      throw fail(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
    }
    if (body.currentPassword === body.newPassword) {
      throw fail(422, 'SAME_PASSWORD', 'Choose a password that is different from the current one.');
    }
    const passwordHash = await hashPassword(body.newPassword);
    // Match the credential actually checked, serialize account changes, and bind issuance
    // to the still-active caller. All effects, including audit and replacement, commit together.
    const session = await withTransaction(collegeDb(db, me.collegeId), async (c) => {
      const changed = await c.query(
        `UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = now(),
                 temporary_password_expires_at = NULL, temporary_password_claimed_at = NULL, updated_at = now()
         WHERE id = $1 AND status = 'active' AND password_hash = $3
           AND (NOT must_change_password OR (temporary_password_claimed_at IS NOT NULL
             AND temporary_password_expires_at > clock_timestamp()))`,
        [me.id, passwordHash, current.password_hash]
      );
      if (changed.rowCount !== 1) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
      const caller = await c.query(
        `SELECT token_hash FROM sessions WHERE user_id = $1 AND token_hash = $2
         AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR UPDATE`, [me.id, me.sessionTokenHash]
      );
      if (caller.rowCount !== 1) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
      const revoked = await revokeAllUserSessions(c, me.id);
      await audit(c, me.id, 'user.password_changed', 'user', me.id, { revokedSessions: revoked, selfService: true });
      return createSession(c, me.id, config.sessionTtlMs);
    });
    hub.disconnectUser(me.id);
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.json({
      user: { id: me.id, email: me.email, fullName: me.fullName, role: me.role },
      mustChangePassword: false,
      csrfToken: session.csrfToken
    });
  });

  router.post('/logout', requireAuth(), async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) await revokeSessionByToken(db, token);
    hub.disconnectSession(req.user!.sessionTokenHash);
    clearSessionCookie(res, config.cookieSecure);
    res.status(204).end();
  });

  return router;
}
