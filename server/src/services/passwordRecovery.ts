import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { withTransaction, type Db } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { hashPassword } from '../lib/passwords.js';
import { randomToken, revokeAllUserSessions, sha256 } from '../lib/sessions.js';

export type RecoveryRole = 'student' | 'driver';
export const RESET_TTL_MS = 5 * 60_000;

function mac(key: string, context: string, ...parts: string[]): string {
  return createHmac('sha256', key).update(JSON.stringify(['campusbus-password-recovery-v1', context, ...parts])).digest('hex');
}
const digestMatches = (a: string, b: string) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/** Keep the same persisted rate limits for eligible and unknown identities across requests and instances. */
export async function issueRecovery(db: Db, key: string, email: string, role: RecoveryRole) {
  const identity = mac(key, 'identity', role, email);
  const nonce = randomToken();
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const hash = mac(key, 'code', identity, nonce, code);
  const { rows: [issued] } = await db.query<{ eligible: boolean }>(
    `INSERT INTO password_recovery (
        identity_hash, user_id, user_updated_at, challenge_nonce, code_hash, code_expires_at,
        window_started_at, issued_count, last_issued_at
      )
      SELECT $1, candidate.id, candidate.updated_at, $4, $5, now() + interval '10 minutes', now(), 1, now()
      FROM (SELECT 1) base LEFT JOIN LATERAL (
        SELECT u.id, u.updated_at FROM users u JOIN colleges c ON c.id = u.college_id
        WHERE u.email = $2 AND u.role = $3 AND u.status = 'active' AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
      ) candidate ON true
      ON CONFLICT (identity_hash) DO UPDATE SET
        user_id = EXCLUDED.user_id, user_updated_at = EXCLUDED.user_updated_at,
        challenge_nonce = EXCLUDED.challenge_nonce, code_hash = EXCLUDED.code_hash,
        code_expires_at = EXCLUDED.code_expires_at, incorrect_attempts = 0,
        reset_hash = NULL, reset_expires_at = NULL,
        window_started_at = CASE WHEN password_recovery.window_started_at <= now() - interval '1 hour'
          THEN now() ELSE password_recovery.window_started_at END,
        issued_count = CASE WHEN password_recovery.window_started_at <= now() - interval '1 hour'
          THEN 1 ELSE password_recovery.issued_count + 1 END,
        last_issued_at = now()
      WHERE password_recovery.last_issued_at <= now() - interval '60 seconds'
        AND (password_recovery.window_started_at <= now() - interval '1 hour' OR password_recovery.issued_count < 5)
      RETURNING user_id IS NOT NULL AS eligible`, [identity, email, role, nonce, hash]);
  return issued?.eligible ? { email, code } : null;
}

export async function verifyRecovery(db: Db, key: string, email: string, role: RecoveryRole, code: string) {
  const identity = mac(key, 'identity', role, email);
  return withTransaction(db, async (c) => {
    const { rows: [challenge] } = await c.query<{ challenge_nonce: string; code_hash: string; eligible: boolean }>(
      `SELECT challenge_nonce, code_hash, user_id IS NOT NULL AS eligible
       FROM password_recovery WHERE identity_hash = $1 AND code_expires_at > clock_timestamp()
        AND incorrect_attempts < 5 AND code_hash IS NOT NULL FOR UPDATE`, [identity]);
    if (!challenge) return null;
    const matches = digestMatches(challenge.code_hash, mac(key, 'code', identity, challenge.challenge_nonce, code));
    if (!matches || !challenge.eligible) {
      await c.query('UPDATE password_recovery SET incorrect_attempts = incorrect_attempts + 1 WHERE identity_hash = $1', [identity]);
      return null;
    }
    const eligible = await c.query(
      `SELECT 1 FROM password_recovery r JOIN users u ON u.id = r.user_id JOIN colleges col ON col.id = u.college_id
       WHERE r.identity_hash = $1 AND r.user_updated_at = u.updated_at AND u.email = $2 AND u.role = $3
         AND u.status = 'active' AND col.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)`, [identity, email, role]);
    if (!eligible.rowCount) return null;
    const token = randomToken();
    await c.query(
      `UPDATE password_recovery SET code_hash = NULL, challenge_nonce = NULL, code_expires_at = NULL, reset_hash = $2,
         reset_expires_at = clock_timestamp() + ($3::integer * interval '1 millisecond') WHERE identity_hash = $1`,
      [identity, sha256(token), RESET_TTL_MS]);
    return token;
  });
}

export async function resetRecoveredPassword(db: Db, token: string, role: RecoveryRole, password: string) {
  const tokenHash = sha256(token);
  const { rows: [probe] } = await db.query<{ user_id: number }>(
    'SELECT user_id FROM password_recovery WHERE reset_hash = $1 AND reset_expires_at > clock_timestamp()', [tokenHash]);
  if (!probe) return null;
  const passwordHash = await hashPassword(password);
  return withTransaction(db, async (c) => {
    const { rows: [account] } = await c.query<{ email: string; college_id: number }>(
      `SELECT u.email, u.college_id FROM users u JOIN colleges col ON col.id = u.college_id
       WHERE u.id = $1 AND u.role = $2 AND u.status = 'active' AND col.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
       FOR SHARE OF col FOR UPDATE OF u`, [probe.user_id, role]);
    if (!account) return null;
    const consumed = await c.query(
      `UPDATE password_recovery r SET reset_hash = NULL, reset_expires_at = NULL, user_updated_at = NULL
       FROM users u WHERE r.reset_hash = $1 AND r.user_id = u.id AND u.id = $2
         AND r.reset_expires_at > clock_timestamp() AND r.user_updated_at = u.updated_at`, [tokenHash, probe.user_id]);
    if (!consumed.rowCount) return null;
    await c.query(
      `UPDATE users SET password_hash = $2, must_change_password = false, password_setup_pending = false,
         recovery_email_verified_address = email, password_changed_at = now(), updated_at = now() WHERE id = $1`,
      [probe.user_id, passwordHash]);
    await c.query('DELETE FROM account_password_links WHERE user_id = $1', [probe.user_id]);
    const revokedSessions = await revokeAllUserSessions(c, probe.user_id);
    await auditPlatform(c, probe.user_id, 'account.password_reset', 'user', probe.user_id, {
      collegeId: account.college_id, revokedSessions, selfService: true
    });
    return { userId: probe.user_id, email: account.email };
  });
}
