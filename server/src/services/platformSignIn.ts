import { withTransaction, type Db, type Queryable } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { fail } from '../lib/http.js';
import { beginChallenge } from '../lib/platformMfa.js';

export async function assertStillPlatform(client: Queryable, userId: number, checkedHash?: string) {
  const { rows: [user] } = await client.query<{ id: number; email: string; full_name: string; role: string; password_hash: string }>(
    `SELECT id, email, full_name, role, password_hash FROM users
      WHERE id = $1 AND role = 'admin' AND status = 'active' AND NOT must_change_password FOR UPDATE`,
    [userId]
  );
  const invalid = () => fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  if (!user || (checkedHash !== undefined && user.password_hash !== checkedHash)) throw invalid();
  const grant = await client.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  if (!grant.rowCount) throw invalid();
  return user;
}

/** Both password entry points share challenge creation and authorization. */
export async function platformPasswordChallenge(
  db: Db,
  key: Buffer | undefined,
  account: { id: number; password_hash: string },
  enrollmentToken?: string
) {
  if (!key) throw fail(503, 'PLATFORM_MFA_NOT_CONFIGURED', 'Platform authentication is unavailable. Contact the service operator.');
  const challenge = await withTransaction(db, async (client) => {
    const user = await assertStillPlatform(client, account.id, account.password_hash);
    return beginChallenge(client, key, user, new Date(), enrollmentToken);
  });
  if ('refused' in challenge) {
    await auditPlatform(db, account.id, 'platform.enrollment_refused', 'user', account.id, { reason: challenge.refused }, 'refused');
    throw fail(403, challenge.refused, 'Authenticator setup needs a one-time enrollment code from the platform operator.');
  }
  return {
    mfa: {
      purpose: challenge.purpose,
      challenge: challenge.token,
      expiresAt: challenge.expiresAt,
      ...(challenge.enrollment ? { enrollment: challenge.enrollment } : {})
    }
  };
}
