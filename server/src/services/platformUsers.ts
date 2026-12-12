import type { FreshnessThresholds } from '@campusbus/shared';
import type { Db, Queryable } from '../db.js';
import { collegeDb, withTransaction } from '../db.js';
import { fail, page } from '../lib/http.js';
import { auditPlatform } from '../lib/audit.js';
import { hashPassword } from '../lib/passwords.js';
import { PLATFORM_IDLE_MS, randomToken, revokeAllUserSessions } from '../lib/sessions.js';
import type { LiveHub } from '../realtime/hub.js';
import { newAccountLink } from './accountLinks.js';
import { getBusLive } from './live.js';
import { recordDriverNotification } from './driverNotifications.js';
import { clearLiveAssignments } from './liveAssignment.js';

export type AccountRole = 'student' | 'driver' | 'admin';
export type AccountStatus = 'active' | 'disabled';

export interface AccountQuery {
  role?: AccountRole;
  collegeId?: number;
  status?: AccountStatus;
  platform?: 'granted' | 'none';
  q?: string;
  limit: number;
  offset: number;
}

/** Audit meta keys that may be shown to operators. Anything else is dropped, so secrets cannot leak through history. */
const PLATFORM_IDLE_SQL = `interval '${PLATFORM_IDLE_MS} milliseconds'`;
const SAFE_META_KEYS = new Set([
  'reason', 'role', 'from', 'to', 'collegeId', 'revokedSessions', 'endedTrips', 'releasedAssignments', 'status', 'purpose', 'severity', 'published', 'count', 'code', 'driverId', 'busId', 'routeId', 'replacedBy', 'requestId', 'outcome'
]);

type MetaValue = string | number | boolean | null;

/** Protects the platform. A grant can be removed only by the operator CLI, never from this interface. */
const OWNER_PROTECTED = 'This account holds platform access. Its status and password can be changed only by the platform operator.';

export function sanitizeMeta(meta: Record<string, unknown> | null | undefined): Record<string, MetaValue> {
  const out: Record<string, MetaValue> = {};
  for (const [key, value] of Object.entries(meta ?? {})) {
    if (!SAFE_META_KEYS.has(key)) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

/** Escapes LIKE wildcards so that the operator's text is matched literally. */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** Paged, filterable directory across every college. Never returns password hashes or MFA material. */
export async function listAccounts(db: Queryable, query: AccountQuery) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.role) {
    params.push(query.role);
    where.push(`u.role = $${params.length}`);
  }
  if (query.collegeId) {
    params.push(query.collegeId);
    where.push(`u.college_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`u.status = $${params.length}`);
  }
  if (query.platform === 'granted') where.push('pa.user_id IS NOT NULL');
  if (query.platform === 'none') where.push('pa.user_id IS NULL');
  if (query.q) {
    params.push(likePattern(query.q));
    where.push(`(u.full_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(query.limit, query.offset);
  const { rows } = await db.query<{
    id: number;
    email: string;
    fullName: string;
    role: AccountRole;
    status: AccountStatus;
    mustChangePassword: boolean;
    createdAt: Date;
    collegeId: number;
    collegeSlug: string;
    collegeName: string;
    collegeStatus: string;
    platformAccess: boolean;
    openSessions: number;
    lastSessionAt: Date | null;
    total: number;
  }>(
    `SELECT u.id, u.email, u.full_name AS "fullName", u.role, u.status,
            u.must_change_password AS "mustChangePassword", u.created_at AS "createdAt",
            c.id AS "collegeId", c.slug AS "collegeSlug", c.name AS "collegeName", c.status AS "collegeStatus",
            (pa.user_id IS NOT NULL) AS "platformAccess",
            (SELECT count(*)::int FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()
              AND u.status = 'active'
              AND ((s.scope = 'college' AND c.status = 'active')
                   OR (s.scope = 'platform' AND pa.user_id IS NOT NULL AND NOT u.must_change_password
                       AND s.absolute_expires_at > now() AND s.last_active_at > now() - ${PLATFORM_IDLE_SQL}))) AS "openSessions",
            (SELECT max(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS "lastSessionAt",
            count(*) OVER() AS total
       FROM users u
       JOIN colleges c ON c.id = u.college_id
       LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.revoked_at IS NULL
       ${clause}
      ORDER BY u.full_name, u.id
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  const result = page(rows, query.limit, query.offset);
  return {
    ...result,
    items: result.items.map((r) => ({
      id: r.id,
      email: r.email,
      fullName: r.fullName,
      role: r.role,
      status: r.status,
      mustChangePassword: r.mustChangePassword,
      createdAt: r.createdAt,
      college: { id: r.collegeId, slug: r.collegeSlug, name: r.collegeName, status: r.collegeStatus },
      platformAccess: r.platformAccess,
      openSessions: r.openSessions,
      lastSessionAt: r.lastSessionAt
    }))
  };
}

/**
 * Full detail for one account: profile, college, platform grant state, MFA enrolment, open session counts and
 * recent history. History is limited to user-scoped audit entries, and each entry's meta is allowlisted.
 */
export async function accountDetail(db: Queryable, userId: number) {
  const { rows: [account] } = await db.query<{
    id: number;
    email: string;
    fullName: string;
    role: AccountRole;
    status: AccountStatus;
    mustChangePassword: boolean;
    passwordChangedAt: Date | null;
    createdAt: Date;
    collegeId: number;
    collegeSlug: string;
    collegeName: string;
    collegeStatus: string;
    platformGrantedAt: Date | null;
  }>(
    `SELECT u.id, u.email, u.full_name AS "fullName", u.role, u.status,
            u.must_change_password AS "mustChangePassword", u.password_changed_at AS "passwordChangedAt",
            u.created_at AS "createdAt", c.id AS "collegeId", c.slug AS "collegeSlug", c.name AS "collegeName",
            c.status AS "collegeStatus", pa.granted_at AS "platformGrantedAt"
       FROM users u
       JOIN colleges c ON c.id = u.college_id
       LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.revoked_at IS NULL
      WHERE u.id = $1`,
    [userId]
  );
  if (!account) throw fail(404, 'NOT_FOUND', 'Account not found.');

  const [sessions, factor, activity] = await Promise.all([
    db.query<{ collegeSessions: number; platformSessions: number }>(
      `SELECT count(*) FILTER (WHERE scope = 'college' AND $2)::int AS "collegeSessions",
              count(*) FILTER (WHERE scope = 'platform' AND $3 AND absolute_expires_at > now()
                               AND last_active_at > now() - ${PLATFORM_IDLE_SQL})::int AS "platformSessions"
         FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [userId, account.status === 'active' && account.collegeStatus === 'active',
        account.status === 'active' && account.platformGrantedAt !== null && !account.mustChangePassword]
    ),
    db.query<{ verified_at: Date | null }>('SELECT verified_at FROM platform_mfa_factors WHERE user_id = $1', [userId]),
    db.query<{ action: string; at: Date; actorId: number | null; actorName: string | null; meta: Record<string, unknown> }>(
      `SELECT a.action, a.created_at AS at, a.actor_id AS "actorId", actor.full_name AS "actorName", a.meta
         FROM audit_events a
         LEFT JOIN users actor ON actor.id = a.actor_id
        WHERE a.entity = 'user' AND a.entity_id = $1
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 50`,
      [String(userId)]
    )
  ]);

  return {
    account: {
      id: account.id,
      email: account.email,
      fullName: account.fullName,
      role: account.role,
      status: account.status,
      mustChangePassword: account.mustChangePassword,
      passwordChangedAt: account.passwordChangedAt,
      createdAt: account.createdAt,
      college: { id: account.collegeId, slug: account.collegeSlug, name: account.collegeName, status: account.collegeStatus }
    },
    platform: {
      granted: account.platformGrantedAt !== null,
      grantedAt: account.platformGrantedAt,
      mfaEnrolled: Boolean(factor.rows[0]?.verified_at)
    },
    sessions: sessions.rows[0] ?? { collegeSessions: 0, platformSessions: 0 },
    activity: activity.rows.map((a) => ({
      action: a.action,
      at: a.at,
      actorId: a.actorId,
      actorName: a.actorName,
      meta: sanitizeMeta(a.meta)
    }))
  };
}

interface LockedAccount {
  id: number;
  role: AccountRole;
  status: AccountStatus;
  college_id: number;
  granted: boolean;
}

/** Locks the account row and reports whether it holds platform access. Every mutation starts here. */
async function lockAccount(c: Queryable, userId: number): Promise<LockedAccount> {
  const { rows: [row] } = await c.query<Omit<LockedAccount, 'granted'>>(
    'SELECT id, role, status, college_id FROM users WHERE id = $1 FOR UPDATE', [userId]);
  if (!row) throw fail(404, 'NOT_FOUND', 'Account not found.');
  const grant = await c.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  return { ...row, granted: Boolean(grant.rowCount) };
}

export interface AdministratorInput {
  collegeId: number;
  email: string;
  fullName: string;
}

/** Creates a college administrator whose first password must be selected through the setup link. */
export async function createAdministrator(db: Db, input: AdministratorInput, actorId: number) {
  // Hashing is deliberately outside the transaction so the row lock is held for as short a time as possible.
  const passwordHash = await hashPassword(randomToken());
  const created = await withTransaction(db, async (c) => {
    const { rows: [college] } = await c.query<{ id: number; slug: string; name: string; status: string }>(
      'SELECT id, slug, name, status FROM colleges WHERE id = $1 FOR SHARE',
      [input.collegeId]
    );
    if (!college) throw fail(404, 'NOT_FOUND', 'College not found.');
    if (college.status !== 'active') {
      throw fail(409, 'COLLEGE_NOT_ACTIVE', 'Administrators can be added only to an active college.', { status: college.status });
    }
    let user: { id: number; email: string; fullName: string; role: string; status: string };
    try {
      const { rows: [row] } = await c.query<typeof user>(
        `INSERT INTO users (email, full_name, role, password_hash, college_id, must_change_password, password_setup_pending)
         VALUES ($1, $2, 'admin', $3, $4, true, true)
         RETURNING id, email, full_name AS "fullName", role, status`,
        [input.email, input.fullName, passwordHash, college.id]
      );
      user = row!;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw fail(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
      throw err;
    }
    await auditPlatform(c, actorId, 'platform.admin_created', 'user', user.id, { collegeId: college.id, role: 'admin' });
    return { user, college, link: await newAccountLink(c, user.id, 'setup') };
  });
  return {
    user: { ...created.user, collegeId: created.college.id, collegeSlug: created.college.slug, collegeName: created.college.name },
    link: created.link
  };
}

/** Publishes the live state of buses whose assignment changed, so student and admin dashboards update at once. */
export async function publishBusChanges(
  db: Db,
  hub: LiveHub,
  collegeId: number,
  changed: { busId: number; driverId?: number | null; previousRouteId?: number | null }[],
  thresholds: FreshnessThresholds
): Promise<void> {
  if (changed.length === 0) return;
  const scoped = collegeDb(db, collegeId);
  for (const { busId, driverId, previousRouteId } of changed) {
    const live = await getBusLive(scoped, busId, thresholds);
    if (live) hub.publishBus(live, collegeId, driverId ?? undefined, previousRouteId ?? null);
  }
  hub.invalidateStudentFleet(collegeId);
}

export interface StatusResult {
  endedTrips: number;
  releasedAssignments: number;
  revokedSessions: number;
}

export interface StatusInput {
  userId: number;
  status: AccountStatus;
  actorId: number;
  reason?: string;
  endActiveTrips?: boolean;
}

/**
 * Suspends or reactivates an account. Suspension revokes every session, ends the account's running trip only when
 * the operator confirms it (recorded as administrative, never as a completed journey), releases the assignment,
 * notifies the driver and disconnects live sockets. Reactivation restores only the status. Nothing ended is restored.
 */
export async function setAccountStatus(db: Db, hub: LiveHub, input: StatusInput, thresholds: FreshnessThresholds): Promise<StatusResult> {
  if (input.userId === input.actorId && input.status === 'disabled') {
    throw fail(422, 'CANNOT_SUSPEND_SELF', 'You cannot suspend your own account.');
  }
  if (input.status === 'disabled' && !input.reason) {
    throw fail(422, 'REASON_REQUIRED', 'Give a reason for suspending this account.');
  }
  const affectedBusIds: number[] = [];
  const previousByBus = new Map<number, number | null>();
  const result = await withTransaction(db, async (c) => {
    const account = await lockAccount(c, input.userId);
    if (input.status === 'disabled' && account.granted) throw fail(409, 'PLATFORM_ADMIN_PROTECTED', OWNER_PROTECTED);
    if (account.status === input.status) {
      throw fail(409, 'INVALID_TRANSITION', `This account is already ${input.status === 'active' ? 'active' : 'suspended'}.`, { status: account.status });
    }

    let endedTrips = 0;
    let releasedAssignments = 0;
    let revokedSessions = 0;
    if (input.status === 'disabled') {
      const { rows: [running] } = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM trips WHERE driver_id = $1 AND status = 'active'",
        [input.userId]
      );
      const activeTrips = running?.n ?? 0;
      if (activeTrips > 0 && !input.endActiveTrips) {
        throw fail(409, 'ACTIVE_TRIPS', `${activeTrips} trip(s) are running for this account. Confirm that they should end before continuing.`, { activeTrips });
      }
    }

    await c.query('UPDATE users SET status = $2, updated_at = now() WHERE id = $1', [input.userId, input.status]);

    if (input.status === 'disabled') {
      revokedSessions = await revokeAllUserSessions(c, input.userId);
      const trips = await c.query<{ id: number; bus_id: number }>(
        "UPDATE trips SET status = 'ended', ended_at = now(), end_reason = 'administrative' WHERE driver_id = $1 AND status = 'active' RETURNING id, bus_id",
        [input.userId]
      );
      endedTrips = trips.rows.length;
      for (const t of trips.rows) {
        await c.query(
          'UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now() WHERE bus_id = $1 AND trip_id = $2',
          [t.bus_id, t.id]
        );
        affectedBusIds.push(t.bus_id);
      }
      const released = await c.query<{ id: number; bus_id: number }>(
        'UPDATE assignments SET active = false, ended_at = now() WHERE driver_id = $1 AND active RETURNING id, bus_id',
        [input.userId]
      );
      releasedAssignments = released.rows.length;
      for (const r of released.rows) {
        await recordDriverNotification(c, { driverId: input.userId, assignmentId: r.id, kind: 'revoked' });
        await c.query('UPDATE bus_live SET version = version + 1, updated_at = now() WHERE bus_id = $1', [r.bus_id]);
        affectedBusIds.push(r.bus_id);
      }
      for (const cleared of await clearLiveAssignments(c, affectedBusIds)) previousByBus.set(cleared.busId, cleared.previousRouteId);
    }

    await auditPlatform(c, input.actorId, input.status === 'disabled' ? 'platform.user_suspended' : 'platform.user_reactivated', 'user', input.userId, {
      collegeId: account.college_id,
      role: account.role,
      from: account.status,
      to: input.status,
      reason: input.reason ?? null,
      endedTrips,
      releasedAssignments,
      revokedSessions
    });
    return { collegeId: account.college_id, endedTrips, releasedAssignments, revokedSessions };
  });

  if (input.status === 'disabled') hub.disconnectUser(input.userId);
  await publishBusChanges(db, hub, result.collegeId, affectedBusIds.map((busId) => ({ busId, previousRouteId: previousByBus.get(busId) ?? null })), thresholds);
  return { endedTrips: result.endedTrips, releasedAssignments: result.releasedAssignments, revokedSessions: result.revokedSessions };
}

/** Issues a link for the verified recovery address. A pending administrator setup can be resent. */
export async function resetAccountPassword(db: Db, input: { userId: number; actorId: number; reason: string }) {
  if (input.userId === input.actorId) throw fail(422, 'CANNOT_RESET_SELF', 'Use Settings to change your own password.');
  return withTransaction(db, async (c) => {
    const account = await lockAccount(c, input.userId);
    if (account.granted) throw fail(409, 'PLATFORM_ADMIN_PROTECTED', OWNER_PROTECTED);
    const { rows: [recovery] } = await c.query<{ verified: boolean | null; pending: boolean; college_status: string }>(
      `SELECT u.recovery_email_verified_address = u.email AS verified, u.password_setup_pending AS pending, col.status AS college_status
       FROM users u JOIN colleges col ON col.id = u.college_id WHERE u.id = $1`, [input.userId]);
    if (account.status !== 'active' || recovery!.college_status !== 'active') {
      throw fail(409, 'ACCOUNT_NOT_ACTIVE', 'The account and its college must be active.');
    }
    if (!recovery!.pending && !recovery!.verified) {
      throw fail(409, 'RECOVERY_EMAIL_NOT_VERIFIED', 'The account owner must verify their recovery email before a reset link can be sent.');
    }
    const purpose = recovery!.pending ? 'setup' : 'reset';
    await auditPlatform(c, input.actorId, 'platform.password_link_requested', 'user', input.userId, {
      collegeId: account.college_id, role: account.role, reason: input.reason, purpose
    });
    return newAccountLink(c, input.userId, purpose);
  });
}

/** Signs out every session for another account. Self-revocation is refused here; Settings handles it. */
export async function revokeAccountSessions(db: Db, hub: LiveHub, input: { userId: number; actorId: number; reason?: string }): Promise<number> {
  if (input.userId === input.actorId) {
    throw fail(422, 'CANNOT_REVOKE_SELF', 'Use Sign out everywhere in Settings to end your own sessions.');
  }
  const revoked = await withTransaction(db, async (c) => {
    const account = await lockAccount(c, input.userId);
    const count = await revokeAllUserSessions(c, input.userId);
    await auditPlatform(c, input.actorId, 'platform.user_sessions_revoked', 'user', input.userId, {
      collegeId: account.college_id,
      role: account.role,
      reason: input.reason ?? null,
      revokedSessions: count
    });
    return count;
  });
  hub.disconnectUser(input.userId);
  return revoked;
}
