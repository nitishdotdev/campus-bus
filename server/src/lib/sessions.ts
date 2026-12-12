import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Response, CookieOptions } from 'express';
import type { Queryable } from '../db.js';

export const SESSION_COOKIE = 'cb_session';

/** Platform sessions end after this long without a user-driven request. Enforced by the server on every request. */
export const PLATFORM_IDLE_MS = 15 * 60_000;
/** Platform sessions end this long after sign-in regardless of activity. Never extended. */
export const PLATFORM_ABSOLUTE_MS = 8 * 3_600_000;
/** Minimum interval between stored activity writes, so a busy operator does not write on every request. */
export const PLATFORM_TOUCH_THROTTLE_MS = 30_000;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export type SessionScope = 'college' | 'platform';

export interface SessionRecord {
  userId: number;
  collegeId: number;
  role: 'student' | 'driver' | 'admin';
  email: string;
  fullName: string;
  userStatus: 'active' | 'disabled';
  /** The account's college status, read on every request. Only 'active' lets college sessions reach tenant routes. */
  collegeStatus: 'active' | 'suspended' | 'archived';
  mustChangePassword: boolean;
  scope: SessionScope;
  /** True only while an explicit, unrevoked platform grant exists for an active administrator. Read on every request. */
  platformGranted: boolean;
  reauthenticatedAt: Date | null;
  lastActiveAt: Date;
  absoluteExpiresAt: Date | null;
  tokenHash: string;
  csrfToken: string;
}

export async function createSession(
  db: Queryable,
  userId: number,
  ttlMs: number,
  scope: SessionScope = 'college',
  reauthenticatedAt: Date | null = null
): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
  const token = randomToken();
  const csrfToken = randomToken();
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.query(
    'INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at, scope, reauthenticated_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [sha256(token), csrfToken, userId, expiresAt, scope, reauthenticatedAt]
  );
  return { token, csrfToken, expiresAt };
}

/**
 * Creates a platform session. Its lifetime is fixed at sign-in: it expires PLATFORM_ABSOLUTE_MS later, and it also
 * expires after PLATFORM_IDLE_MS without user-driven activity. Background polling does not refresh it.
 */
export async function createPlatformSession(
  db: Queryable,
  userId: number,
  reauthenticatedAt: Date | null
): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
  const token = randomToken();
  const csrfToken = randomToken();
  const expiresAt = new Date(Date.now() + PLATFORM_ABSOLUTE_MS);
  await db.query(
    `INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at, scope, reauthenticated_at, last_active_at, absolute_expires_at)
     VALUES ($1, $2, $3, $4, 'platform', $5, now(), $4)`,
    [sha256(token), csrfToken, userId, expiresAt, reauthenticatedAt]
  );
  return { token, csrfToken, expiresAt };
}

/**
 * Records user-driven activity on a platform session. It is a no-op when the session has already idled out, has
 * reached its absolute lifetime, or was written within the throttle window. Returns the stored deadlines, or null
 * when the session is no longer valid.
 */
export async function touchPlatformSession(
  db: Queryable,
  tokenHash: string
): Promise<{ lastActiveAt: Date; idleExpiresAt: Date; absoluteExpiresAt: Date } | null> {
  await db.query(
    `UPDATE sessions SET last_active_at = now()
      WHERE token_hash = $1 AND scope = 'platform' AND revoked_at IS NULL
        AND absolute_expires_at > now() AND expires_at > now()
        AND last_active_at > now() - make_interval(secs => $2)
        AND last_active_at < now() - make_interval(secs => $3)`,
    [tokenHash, PLATFORM_IDLE_MS / 1000, PLATFORM_TOUCH_THROTTLE_MS / 1000]
  );
  const { rows } = await db.query<{ last_active_at: Date; absolute_expires_at: Date }>(
    `SELECT last_active_at, absolute_expires_at FROM sessions
      WHERE token_hash = $1 AND scope = 'platform' AND revoked_at IS NULL
        AND absolute_expires_at > now() AND expires_at > now()
        AND last_active_at > now() - make_interval(secs => $2)`,
    [tokenHash, PLATFORM_IDLE_MS / 1000]
  );
  const r = rows[0];
  if (!r) return null;
  const idleExpiresAt = new Date(new Date(r.last_active_at).getTime() + PLATFORM_IDLE_MS);
  return { lastActiveAt: r.last_active_at, idleExpiresAt, absoluteExpiresAt: r.absolute_expires_at };
}

export async function findSession(db: Queryable, token: string): Promise<SessionRecord | null> {
  const { rows } = await db.query<{
    user_id: number;
    college_id: number;
    role: SessionRecord['role'];
    email: string;
    full_name: string;
    user_status: SessionRecord['userStatus'];
    must_change_password: boolean;
    scope: SessionScope;
    platform_granted: boolean;
    reauthenticated_at: Date | null;
    token_hash: string;
    csrf_token: string;
    college_status: SessionRecord['collegeStatus'];
    last_active_at: Date;
    absolute_expires_at: Date | null;
  }>(
    `SELECT s.user_id, u.college_id, u.role, u.email, u.full_name, u.status AS user_status, u.must_change_password,
            s.scope, s.reauthenticated_at, s.token_hash, s.csrf_token, c.status AS college_status,
            s.last_active_at, s.absolute_expires_at,
            (pa.user_id IS NOT NULL AND u.role = 'admin') AS platform_granted
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN colleges c ON c.id = u.college_id
       LEFT JOIN platform_admins pa ON pa.user_id = u.id AND pa.revoked_at IS NULL
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND (s.scope <> 'platform' OR (s.absolute_expires_at > now() AND s.last_active_at > now() - make_interval(secs => $2)))`,
    [sha256(token), PLATFORM_IDLE_MS / 1000]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    userId: r.user_id,
    collegeId: r.college_id,
    role: r.role,
    email: r.email,
    fullName: r.full_name,
    userStatus: r.user_status,
    mustChangePassword: r.must_change_password,
    scope: r.scope,
    platformGranted: r.platform_granted,
    collegeStatus: r.college_status,
    reauthenticatedAt: r.reauthenticated_at,
    lastActiveAt: r.last_active_at,
    absoluteExpiresAt: r.absolute_expires_at,
    tokenHash: r.token_hash,
    csrfToken: r.csrf_token
  };
}

/** Postgres channel that tells every server instance to close sockets for a revoked user or session. */
export const REVOCATION_CHANNEL = 'campusbus_revocations';

/**
 * Announces a revocation. NOTIFY is delivered only when the surrounding transaction commits, so a
 * rolled-back revocation closes nothing. Running it on the caller's connection keeps it in that transaction.
 */
export async function announceRevocation(db: Queryable, payload: { userId?: number; sessionHash?: string; collegeId?: number }): Promise<void> {
  await db.query('SELECT pg_notify($1, $2)', [REVOCATION_CHANNEL, JSON.stringify(payload)]);
}

export async function revokeUserSessions(db: Queryable, userId: number): Promise<void> {
  await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await announceRevocation(db, { userId });
}

/** Revokes every session for a user (used after a password change or reset). */
export async function revokeAllUserSessions(db: Queryable, userId: number): Promise<number> {
  const r = await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await announceRevocation(db, { userId });
  return r.rowCount ?? 0;
}

export async function revokeSessionByToken(db: Queryable, token: string): Promise<void> {
  const hash = sha256(token);
  await db.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [hash]);
  await announceRevocation(db, { sessionHash: hash });
}

export function csrfMatches(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sessionCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: '/',
    maxAge: maxAgeMs
  };
}

export function setSessionCookie(res: Response, token: string, secure: boolean, maxAgeMs: number): void {
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions(secure, maxAgeMs));
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions(secure, 0));
}
