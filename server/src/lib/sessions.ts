import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Response, CookieOptions } from 'express';
import type { Queryable } from '../db.js';

export const SESSION_COOKIE = 'cb_session';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface SessionRecord {
  userId: number;
  collegeId: number;
  role: 'student' | 'driver' | 'admin';
  email: string;
  fullName: string;
  userStatus: 'active' | 'disabled';
  mustChangePassword: boolean;
  tokenHash: string;
  csrfToken: string;
}

export async function createSession(
  db: Queryable,
  userId: number,
  ttlMs: number
): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
  const token = randomToken();
  const csrfToken = randomToken();
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.query(
    'INSERT INTO sessions (token_hash, csrf_token, user_id, expires_at) VALUES ($1, $2, $3, $4)',
    [sha256(token), csrfToken, userId, expiresAt]
  );
  return { token, csrfToken, expiresAt };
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
    token_hash: string;
    csrf_token: string;
  }>(
    `SELECT s.user_id, u.college_id, u.role, u.email, u.full_name, u.status AS user_status, u.must_change_password, s.token_hash, s.csrf_token
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [sha256(token)]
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
export async function announceRevocation(db: Queryable, payload: { userId?: number; sessionHash?: string }): Promise<void> {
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
