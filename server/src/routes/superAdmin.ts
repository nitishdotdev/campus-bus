import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db, Queryable } from '../db.js';
import { fail, idParam, pagination, parseBody } from '../lib/http.js';
import { withTransaction } from '../db.js';
import { PASSWORD_MAX, burnPasswordTime, verifyPassword } from '../lib/passwords.js';
import { auditPlatform } from '../lib/audit.js';
import {
  clearSessionCookie,
  createPlatformSession,
  createSession,
  PLATFORM_ABSOLUTE_MS,
  PLATFORM_IDLE_MS,
  touchPlatformSession,
  announceRevocation,
  revokeAllUserSessions,
  revokeSessionByToken,
  setSessionCookie,
  sha256,
  SESSION_COOKIE
} from '../lib/sessions.js';
import { requirePlatform, requireRecentAuth, requireSession } from '../middleware/auth.js';
import { rateLimitAddress } from '../lib/rateLimitAddress.js';
import {
  beginChallenge,
  completeWithCode,
  completeWithRecoveryCode,
  consumeEnrollmentAuthorization,
  regenerateRecoveryCodes,
  storeRecoveryCodes,
  verifyStepUpCode
} from '../lib/platformMfa.js';
import {
  collegeDetail,
  createCollege,
  listColleges,
  transitionCollege,
  type CollegeStatus,
  type LifecycleAction
} from '../services/collegeLifecycle.js';
import { setPublicEnrollment } from '../services/studentEnrollment.js';
import type { LiveHub } from '../realtime/hub.js';
import type { RateLimits } from '../app.js';

const loginEmail = z.string().trim().toLowerCase().max(254);

function loginAccountKey(req: Request): string {
  return loginEmail.safeParse(req.body?.email).data ?? '';
}

const opaqueToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const passwordStepSchema = z.strictObject({
  email: loginEmail,
  password: z.string().min(1).max(PASSWORD_MAX),
  /** Required only to start a first enrollment. Issued by the operator CLI and bound to this account. */
  enrollmentToken: opaqueToken.optional()
});

const challengeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid challenge');
const totpSchema = z.strictObject({ challenge: challengeSchema, code: z.string().regex(/^\d{6}$/) });
const recoverySchema = z.strictObject({ challenge: challengeSchema, code: z.string().min(8).max(32) });
const stepUpSchema = z.strictObject({ password: z.string().min(1).max(PASSWORD_MAX), code: z.string().regex(/^\d{6}$/) });

const collegeSlug = z.string().trim().min(3).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, digits and hyphens.');
const collegeCreateSchema = z.strictObject({
  slug: collegeSlug,
  name: z.string().trim().min(1).max(120)
});
const lifecycleSchema = z.strictObject({
  action: z.enum(['suspend', 'reactivate', 'archive', 'unarchive']),
  reason: z.string().trim().min(3).max(280).optional(),
  endActiveTrips: z.boolean().optional(),
  acknowledgeOpenIncidents: z.boolean().optional()
});
const collegeStatusFilter = z.enum(['active', 'suspended', 'archived']);

const INVALID = 'Email or password is incorrect.';
const MFA_NOT_CONFIGURED = 'Platform sign-in is not configured on this server.';

/**
 * Platform routes, mounted under /api/super-admin. A platform session is issued only after the password,
 * an active platform grant and a verified authenticator (or a recovery code) have all succeeded.
 * No route trusts a role, scope or flag from the request body.
 */
export function superAdminRouter(deps: { db: Db; config: Config; hub: LiveHub; limits: RateLimits }): Router {
  const { db, config, hub, limits } = deps;
  const router = Router();
  // User-driven platform requests refresh the idle clock. Background GETs (the 60-second session check) do not, so
  // a tab left open cannot keep an unattended platform session alive. Writes are always user-driven.
  router.use(async (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if ((/^\/socket-ticket\/?$/i).test(req.path) || req.user?.scope !== 'platform') return next();
    try {
      await touchPlatformSession(db, req.user.sessionTokenHash);
      next();
    } catch (err) {
      next(err);
    }
  });


  // Every platform response can carry a challenge, a session, an enrollment secret or recovery codes.
  // None of them may be cached by a browser or an intermediary.
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    next();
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
  const passwordStepPerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginFailuresPerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `platform-acct:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts. Try again later.' } }
  });
  const passwordStepIssuePerAccount = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.sessionIssuePerAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `platform-issue:${loginAccountKey(req)}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts for this account. Try again later.' } }
  });
  // Every second factor attempt counts against the challenge (five attempts) and against the network.
  const secondFactorPerIp = rateLimit({
    windowMs: limits.windowMs,
    limit: limits.loginPerIp,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts from this network. Try again later.' } }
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

  function requireMfaKey(): Buffer {
    if (!config.platformMfaKey) throw fail(503, 'PLATFORM_MFA_NOT_CONFIGURED', MFA_NOT_CONFIGURED);
    return config.platformMfaKey;
  }

  /** Every second-factor failure is a 401 with a stable code. The attempts left is returned only for wrong codes. */
  function mfaFailure(reason: string, attemptsLeft?: number): never {
    const messages: Record<string, string> = {
      CHALLENGE_INVALID: 'This sign-in has expired or was already used. Sign in again.',
      CHALLENGE_EXHAUSTED: 'Too many incorrect attempts. Sign in again.',
      INVALID_CODE: 'That code is not correct.',
      CODE_REUSED: 'That code was already used. Wait for the next code.',
      INVALID_RECOVERY_CODE: 'That recovery code is not valid or was already used.'
    };
    throw fail(401, reason, messages[reason] ?? 'Sign-in could not be completed.', attemptsLeft === undefined ? undefined : { attemptsLeft });
  }

  /** Confirms, inside a transaction, that the account still holds an active grant and is active. */
  async function assertStillPlatform(client: Queryable, userId: number, checkedHash?: string) {
    const { rows: [user] } = await client.query<{ id: number; email: string; full_name: string; role: string; password_hash: string }>(
      `SELECT id, email, full_name, role, password_hash FROM users
        WHERE id = $1 AND role = 'admin' AND status = 'active' AND NOT must_change_password FOR UPDATE`,
      [userId]
    );
    if (!user || (checkedHash !== undefined && user.password_hash !== checkedHash)) throw fail(401, 'INVALID_CREDENTIALS', INVALID);
    const grant = await client.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    if (!grant.rowCount) throw fail(401, 'INVALID_CREDENTIALS', INVALID);
    return user;
  }

  // Step 1: the password. Success returns a challenge, never a session.
  router.post('/login', loginPerIp, passwordStepIssuePerAccount, passwordStepPerAccount, async (req, res) => {
    const key = requireMfaKey();
    const body = parseBody(passwordStepSchema, req.body);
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
    const challenge = await withTransaction(db, async (client) => {
      const user = await assertStillPlatform(client, found.id, found.password_hash);
      return beginChallenge(client, key, user, new Date(), body.enrollmentToken);
    });
    if ('refused' in challenge) {
      await auditPlatform(db, found.id, 'platform.enrollment_refused', 'user', found.id, { reason: challenge.refused }, 'refused');
      throw fail(403, challenge.refused, 'Authenticator setup needs a one-time enrollment code from the platform operator.');
    }
    res.json({
      mfa: {
        purpose: challenge.purpose,
        challenge: challenge.token,
        expiresAt: challenge.expiresAt,
        ...(challenge.enrollment ? { enrollment: challenge.enrollment } : {})
      }
    });
  });

  // Step 2: an authenticator code. Enrollment is completed here the first time.
  router.post('/login/mfa', secondFactorPerIp, async (req, res) => {
    const key = requireMfaKey();
    const body = parseBody(totpSchema, req.body);
    const outcome = await completeWithCode(db, key, body.challenge, body.code, new Date(), async (client, userId, purpose) => {
      const user = await assertStillPlatform(client, userId);
      let recoveryCodes: string[] | undefined;
      if (purpose === 'enroll') {
        // The operator-issued code is spent here, in the same transaction as the verified factor. If it has
        // expired in the meantime, nothing is committed.
        if (!(await consumeEnrollmentAuthorization(client, userId))) {
          throw fail(403, 'ENROLLMENT_AUTHORIZATION_REQUIRED', 'Authenticator setup needs a one-time enrollment code from the platform operator.');
        }
        // Enrollment replaces every other session for the account, then issues one fresh platform session.
        await revokeAllUserSessions(client, userId);
        recoveryCodes = await storeRecoveryCodes(client, key, userId);
        await auditPlatform(client, userId, 'platform.mfa_enrolled', 'user', userId, { recoveryCodes: recoveryCodes.length });
      } else {
        await auditPlatform(client, userId, 'platform.mfa_verified', 'user', userId, {});
      }
      const session = await createPlatformSession(client, userId, new Date());
      return { user, session, recoveryCodes };
    });
    if (!outcome.ok) mfaFailure(outcome.reason, outcome.attemptsLeft);
    const { user, session, recoveryCodes } = outcome.value;
    setSessionCookie(res, session.token, config.cookieSecure, PLATFORM_ABSOLUTE_MS);
    res.json({
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      scope: 'platform',
      csrfToken: session.csrfToken,
      ...(recoveryCodes ? { recoveryCodes } : {})
    });
  });

  // Alternative second factor. A correct code is single-use. It works only for an account whose authenticator is verified, and it never resets that authenticator.
  router.post('/login/recovery', secondFactorPerIp, async (req, res) => {
    const key = requireMfaKey();
    const body = parseBody(recoverySchema, req.body);
    const outcome = await completeWithRecoveryCode(db, key, body.challenge, body.code, async (client, userId) => {
      const user = await assertStillPlatform(client, userId);
      const session = await createPlatformSession(client, userId, new Date());
      return { user, session };
    });
    if (!outcome.ok) mfaFailure(outcome.reason, outcome.attemptsLeft);
    const { user, session } = outcome.value;
    setSessionCookie(res, session.token, config.cookieSecure, PLATFORM_ABSOLUTE_MS);
    res.json({
      user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      scope: 'platform',
      csrfToken: session.csrfToken
    });
  });

  // ---- College lifecycle ------------------------------------------------------------------------------

  router.get('/colleges', requirePlatform(), async (req, res) => {
    const parsedStatus = req.query.status === undefined || req.query.status === '' ? undefined : collegeStatusFilter.safeParse(req.query.status);
    if (parsedStatus && !parsedStatus.success) throw fail(400, 'VALIDATION_FAILED', 'Status must be active, suspended or archived.');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : undefined;
    const { limit, offset } = pagination(req.query as Record<string, unknown>);
    const result = await listColleges(db, {
      status: parsedStatus?.data as CollegeStatus | undefined,
      q: q || undefined,
      limit,
      offset
    });
    res.json({ ...result, limit, offset });
  });

  router.post('/colleges', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const body = parseBody(collegeCreateSchema, req.body);
    const college = await createCollege(db, body, req.user!.id);
    res.status(201).json({ college: { id: college.id, slug: college.slug, name: college.name, status: college.status, createdAt: college.created_at } });
  });

  router.get('/colleges/:id', requirePlatform(), async (req, res) => {
    res.json(await collegeDetail(db, idParam(req.params.id)));
  });

  router.put('/colleges/:id/public-enrollment', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const { enabled } = parseBody(z.strictObject({ enabled: z.boolean() }), req.body);
    await setPublicEnrollment(db, id, enabled, req.user!.id);
    res.json(await collegeDetail(db, id));
  });

  // One endpoint for every transition, so the rules live in one place (services/collegeLifecycle.ts).
  router.post('/colleges/:id/lifecycle', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(lifecycleSchema, req.body);
    const closes = body.action === 'suspend' || body.action === 'archive';
    if (closes && !body.reason) throw fail(422, 'REASON_REQUIRED', 'Give a reason for suspending or archiving a college.');
    const effects = await transitionCollege(db, id, body.action as LifecycleAction, req.user!.id, {
      reason: body.reason,
      endActiveTrips: body.endActiveTrips,
      acknowledgeOpenIncidents: body.acknowledgeOpenIncidents
    });
    const detail = await collegeDetail(db, id);
    res.json({
      ...detail,
      effects: {
        endedTrips: effects.endedTrips,
        releasedAssignments: effects.releasedAssignments,
        revokedSessions: effects.revokedSessions,
        openIncidents: effects.openIncidents
      }
    });
  });

  /**
   * The client reports real user interaction here (throttled). Returns the server's deadlines so the operator
   * interface can warn before the idle timeout. This is the only read-style request that refreshes the idle clock.
   */
  router.post('/activity', requirePlatform(), async (req, res) => {
    const touched = await touchPlatformSession(db, req.user!.sessionTokenHash);
    if (!touched) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    res.json({
      idleExpiresAt: touched.idleExpiresAt.toISOString(),
      absoluteExpiresAt: touched.absoluteExpiresAt.toISOString(),
      idleTimeoutMs: PLATFORM_IDLE_MS,
      absoluteLifetimeMs: PLATFORM_ABSOLUTE_MS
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
        trips_ended_administratively: number;
        incidents_open: number;
      }>(
        `SELECT
           (SELECT count(*)::int FROM users WHERE role = 'student') AS students,
           (SELECT count(*)::int FROM users WHERE role = 'driver') AS drivers,
           (SELECT count(*)::int FROM users WHERE role = 'admin') AS college_admins,
           (SELECT count(*)::int FROM buses WHERE archived_at IS NULL) AS buses_total,
           (SELECT count(*)::int FROM buses WHERE status = 'active' AND archived_at IS NULL) AS buses_active,
           (SELECT count(*)::int FROM trips WHERE status = 'active') AS trips_live,
           (SELECT count(*)::int FROM trips WHERE status = 'ended' AND (end_reason IS NULL OR end_reason = 'completed')) AS trips_completed,
           (SELECT count(*)::int FROM trips WHERE status = 'ended' AND end_reason = 'administrative') AS trips_ended_administratively,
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

  // Step-up: the password and a current authenticator code. Both are required.
  router.post('/reauth', requirePlatform(), reauthPerAccount, async (req, res) => {
    const key = requireMfaKey();
    const body = parseBody(stepUpSchema, req.body);
    const me = req.user!;
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [me.id]);
    const current = rows[0];
    const passwordOk = current ? await verifyPassword(body.password, current.password_hash) : false;
    const codeOk = passwordOk && await verifyStepUpCode(db, key, me.id, body.code, new Date());
    if (!passwordOk || !codeOk) throw fail(401, 'INVALID_CREDENTIALS', 'The password or authenticator code is incorrect.');
    const refreshed = await db.query(
      `UPDATE sessions s SET reauthenticated_at = clock_timestamp()
         FROM users u, platform_admins pa
        WHERE s.token_hash = $1 AND s.scope = 'platform' AND s.revoked_at IS NULL
          AND s.expires_at > clock_timestamp() AND s.absolute_expires_at > clock_timestamp()
          AND s.last_active_at > clock_timestamp() - make_interval(secs => $3)
          AND s.user_id = u.id AND u.password_hash = $2 AND u.role = 'admin'
          AND u.status = 'active' AND NOT u.must_change_password AND pa.user_id = u.id AND pa.revoked_at IS NULL`,
      [me.sessionTokenHash, current!.password_hash, PLATFORM_IDLE_MS / 1000]
    );
    if (!refreshed.rowCount) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    await auditPlatform(db, me.id, 'platform.reauthenticated', 'user', me.id, { factors: 2 });
    res.status(204).end();
  });

  // Regenerates recovery codes. Requires recent step-up. Codes are returned once.
  router.post('/mfa/recovery-codes', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const key = requireMfaKey();
    const codes = await regenerateRecoveryCodes(db, key, req.user!.id);
    res.json({ recoveryCodes: codes });
  });

  // Moves the same account from platform scope to college scope. The platform session is revoked
  // so that only one session is live, and a fresh college session replaces it.
  router.post('/switch-to-college', requirePlatform(), async (req, res) => {
    const me = req.user!;
    const session = await withTransaction(db, async (client) => {
      const { rows: [college] } = await client.query<{ status: string }>('SELECT status FROM colleges WHERE id = $1 FOR SHARE', [me.collegeId]);
      if (college?.status !== 'active') throw fail(403, 'COLLEGE_NOT_ACTIVE', 'This college is not accepting sign-ins.');
      await assertStillPlatform(client, me.id);
      const claimed = await client.query(
        `UPDATE sessions SET revoked_at = clock_timestamp()
           WHERE token_hash = $1 AND user_id = $2 AND scope = 'platform' AND revoked_at IS NULL
             AND expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
             AND last_active_at > clock_timestamp() - make_interval(secs => $3)`,
        [me.sessionTokenHash, me.id, PLATFORM_IDLE_MS / 1000]
      );
      if (claimed.rowCount !== 1) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
      await announceRevocation(client, { sessionHash: me.sessionTokenHash });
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

  // Sensitive: signs out every session for this account, including other devices. Requires recent step-up.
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
