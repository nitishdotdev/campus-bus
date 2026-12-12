import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { ROLES } from '@campusbus/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { collegeDb, withTransaction } from '../db.js';
import { PASSWORD_MAX, PASSWORD_MIN, burnPasswordTime, hashPassword, verifyPassword } from '../lib/passwords.js';
import { audit } from '../lib/audit.js';
import { clearSessionCookie, createSession, revokeAllUserSessions, revokeSessionByToken, setSessionCookie, SESSION_COOKIE } from '../lib/sessions.js';
import { requireAuth, requireSession } from '../middleware/auth.js';
import { issueSocketTicket } from '../lib/socketTickets.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';
import type { LiveHub } from '../realtime/hub.js';
import { beginEmailVerification, consumeAccountLink, deliverAccountLink, requireAccountMail } from '../services/accountLinks.js';
import { publicColleges, signupCollege } from '../services/studentEnrollment.js';
import type { RateLimits } from '../app.js';

const loginEmail = z.string().trim().toLowerCase().max(254);
const email = loginEmail.pipe(z.email());

function loginAccountKey(req: Request): string {
  return loginEmail.safeParse(req.body?.email).data ?? '';
}

const directorySlug = z.string().min(1).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const signupSchema = z.strictObject({
  collegeSlug: directorySlug.optional(),
  email,
  fullName: z.string().trim().min(1).max(120),
  invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX)
}).refine(b => !(b.collegeSlug && b.invitation), 'Choose a public college or use an invitation, not both.');

const loginSchema = z.strictObject({
  email: loginEmail,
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

  const accountLinkLimits = rateLimit({
    windowMs: 60_000,
    limit: 10,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret)
  });
  const verifyEmailSchema = z.strictObject({ currentPassword: z.string().min(1).max(PASSWORD_MAX) });
  const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
  const consumeLinkSchema = z.discriminatedUnion('purpose', [
    z.strictObject({ token: linkToken, purpose: z.literal('verify') }),
    z.strictObject({ token: linkToken, purpose: z.enum(['setup', 'reset']), newPassword: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX) })
  ]);
  router.post('/recovery-email', requireAuth(), accountLinkLimits, changePasswordFailures, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = parseBody(verifyEmailSchema, req.body);
    const mail = requireAccountMail(config);
    const link = await beginEmailVerification(db, req.user!.id, body.currentPassword);
    if (link) await deliverAccountLink(db, mail, link);
    res.json({ alreadyVerified: link === null });
  });

  router.post('/account-link', accountLinkLimits, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = parseBody(consumeLinkSchema, req.body);
    const userId = await consumeAccountLink(db, body.token, body.purpose, body.purpose === 'verify' ? undefined : body.newPassword);
    if (userId !== null) hub.disconnectUser(userId);
    res.status(204).end();
  });

  router.get('/student-colleges', async (req, res) => {
    const query = parseBody(z.strictObject({ q: z.string().trim().max(80).optional(), after: directorySlug.optional() }), req.query);
    res.set('Cache-Control', 'no-store').json(await publicColleges(db, query.q ?? '', query.after ?? ''));
  });

  router.post('/signup', signupPerIp, async (req, res) => {
    const body = parseBody(signupSchema, req.body);
    const passwordHash = await hashPassword(body.password);
    const { user, session } = await withTransaction(db, async (client) => {
      const { collegeId, method } = await signupCollege(client, body, config.env === 'production');
      const { rows } = await client.query<PublicUser>(
        `INSERT INTO users (email, full_name, role, password_hash, college_id, student_enrollment_method)
         VALUES ($1, $2, 'student', $3, $4, $5)
         RETURNING id, email, full_name AS "fullName", role`,
        [body.email, body.fullName, passwordHash, collegeId, method]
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

  router.post('/login', loginPerIp, sessionIssuePerAccount, loginPerAccount, async (req, res) => {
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
      const { rows: [current] } = await client.query<{ status: string; must_change_password: boolean; college_status: string }>(
        `SELECT u.status, u.must_change_password, c.status AS college_status
           FROM users u JOIN colleges c ON c.id = u.college_id
          WHERE u.id = $1 AND u.role = $2 AND u.password_hash = $3 FOR SHARE OF u`,
        [found.id, body.role, found.password_hash]
      );
      if (!current) throw fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect for this sign-in role.');
      if (current.status !== 'active') {
        throw fail(403, 'ACCOUNT_DISABLED', 'This account is disabled. Contact the transport office.');
      }
      // Checked after the password, so the answer does not reveal anything to someone without it.
      if (current.college_status !== 'active') {
        const blocked = current.college_status === 'archived'
          ? { code: 'COLLEGE_ARCHIVED', message: 'This college has been archived. Its CampusBus access is closed.' }
          : { code: 'COLLEGE_SUSPENDED', message: 'CampusBus access for this college is suspended. Contact the platform operator.' };
        throw fail(403, blocked.code, blocked.message);
      }
      const session = await createSession(client, found.id, config.sessionTtlMs);
      return { session, mustChangePassword: current.must_change_password };
    });
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.json({
      user: { id: found.id, email: found.email, fullName: found.full_name, role: found.role },
      mustChangePassword,
      csrfToken: session.csrfToken
    });
  });

  router.get('/me', requireSession(), (req, res) => {
    const u = req.user!;
    res.json({
      user: { id: u.id, email: u.email, fullName: u.fullName, role: u.role },
      mustChangePassword: u.mustChangePassword,
      csrfToken: req.csrfToken,
      collegeStatus: u.collegeStatus,
      scope: u.scope,
      platformAccess: u.scope === 'platform' && u.platformGranted
    });
  });

  // Required after an administrator issues a temporary password, and available to any
  // signed-in user. Every session for the account is revoked, then a fresh session is
  // issued to the caller, so a stolen session cannot survive the change.
  router.post('/change-password', requireSession(), changePasswordFailures, async (req, res) => {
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
    const { revoked, session } = await withTransaction(db, async (c) => {
      const changed = await c.query(
        "UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = now(), updated_at = now() WHERE id = $1 AND password_hash = $3 AND status = 'active'",
        [me.id, passwordHash, current.password_hash]
      );
      if (!changed.rowCount) throw fail(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
      const live = await c.query('SELECT 1 FROM sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR UPDATE', [me.sessionTokenHash]);
      if (!live.rowCount) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
      await c.query('DELETE FROM platform_mfa_challenges WHERE user_id = $1 AND consumed_at IS NULL', [me.id]);
      await c.query('DELETE FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL', [me.id]);
      const revoked = await revokeAllUserSessions(c, me.id);
      return { revoked, session: await createSession(c, me.id, config.sessionTtlMs) };
    });
    hub.disconnectUser(me.id);
    // Audit rows take their college from the tenant scope. Write through it, never through the raw pool.
    await audit(collegeDb(db, me.collegeId), me.id, 'user.password_changed', 'user', me.id, { revokedSessions: revoked, selfService: true });
    setSessionCookie(res, session.token, config.cookieSecure, config.sessionTtlMs);
    res.json({
      user: { id: me.id, email: me.email, fullName: me.fullName, role: me.role },
      mustChangePassword: false,
      csrfToken: session.csrfToken
    });
  });

  router.post('/logout', requireSession(), async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) await revokeSessionByToken(db, token);
    hub.disconnectSession(req.user!.sessionTokenHash);
    clearSessionCookie(res, config.cookieSecure);
    res.status(204).end();
  });

  return router;
}
