import type { Queryable } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { revokeAllUserSessions } from '../lib/sessions.js';

export const GRANT_LOCK_KEY = 'campusbus.platform_admins';

export async function invalidatePendingEnrollment(client: Queryable, userId: number) {
  await client.query('DELETE FROM platform_mfa_challenges WHERE user_id = $1 AND consumed_at IS NULL', [userId]);
  await client.query('DELETE FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL', [userId]);
}

/** Call under the grant advisory lock with a new or locked, verified administrator. */
export async function grantPlatformAccess(client: Queryable, userId: number, operator: 'cli' | 'owner_workflow'): Promise<number | null> {
  const granted = await client.query(
    `INSERT INTO platform_admins (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET revoked_at = NULL, granted_at = now()
       WHERE platform_admins.revoked_at IS NOT NULL
     RETURNING user_id`,
    [userId]
  );
  if (!granted.rowCount) return null;
  await invalidatePendingEnrollment(client, userId);
  const revoked = await revokeAllUserSessions(client, userId);
  await auditPlatform(client, null, 'platform_admin.granted', 'user', userId, { operator, revokedSessions: revoked });
  return revoked;
}
