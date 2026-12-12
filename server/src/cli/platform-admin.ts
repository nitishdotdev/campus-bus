import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../config.js';
import { createPool, withTransaction, type Queryable } from '../db.js';
import { verifyPassword } from '../lib/passwords.js';
import { auditPlatform } from '../lib/audit.js';
import { revokeAllUserSessions } from '../lib/sessions.js';
import { issueEnrollmentAuthorization, resetFactor } from '../lib/platformMfa.js';
import { isEntrypoint } from '../lib/entry.js';

/**
 * Operator-run platform administration. There is no public route for this.
 *
 *   grant   --email <address>            Grants platform access to an existing administrator.
 *   revoke  --email <address> --confirm <address>   Removes platform access. Refuses the last grant.
 *   list                                 Lists active grants (no secrets).
 *   enroll-authorize --email <address> --confirm <address>  Issues a one-time, 15-minute enrollment code after a password check.
 *   mfa-reset --email <address> --confirm <address>  Removes the authenticator and recovery codes after a password check.
 *
 * Granting asks for the account's own password at a hidden prompt. That proves control of the
 * account. The password hash is never read for writing, changed or printed. Both changes revoke the
 * account's sessions, write an audit row, and run in one transaction. Nothing runs at startup, and
 * nothing is granted from an email match alone.
 */

/** Transaction-scoped lock that serializes every grant and revocation. */
const GRANT_LOCK_KEY = 'campusbus.platform_admins';

async function lockVerifiedAdministrator(client: Queryable, id: number, passwordHash: string) {
  const { rowCount } = await client.query(
    `SELECT id FROM users WHERE id = $1 AND password_hash = $2 AND role = 'admin'
      AND status = 'active' AND NOT must_change_password FOR UPDATE`, [id, passwordHash]);
  if (!rowCount) throw new Error('The account changed or cannot sign in. Nothing was changed.');
}

async function invalidatePendingEnrollment(client: Queryable, userId: number) {
  await client.query('DELETE FROM platform_mfa_challenges WHERE user_id = $1 AND consumed_at IS NULL', [userId]);
  await client.query('DELETE FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL', [userId]);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function argValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Reads a password without echoing it. Requires an interactive terminal. */
export async function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('This command must run in an interactive terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  // Stop echoing the characters typed after the prompt is shown.
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
    if (!muted) process.stdout.write(s);
  };
  const answer = rl.question(question);
  muted = true;
  try {
    return await answer;
  } finally {
    muted = false;
    process.stdout.write('\n');
    rl.close();
  }
}

export async function platformAdmin(
  argv: string[],
  env: NodeJS.ProcessEnv,
  deps: { readPassword?: (question: string) => Promise<string> } = {}
): Promise<string> {
  const readPassword = deps.readPassword ?? promptHidden;
  const [command] = argv;
  const config = loadConfig(env);
  const db = createPool(config);
  try {
    if (command === 'list') {
      const { rows } = await db.query<{ email: string; granted_at: Date }>(
        `SELECT u.email, pa.granted_at FROM platform_admins pa JOIN users u ON u.id = pa.user_id
          WHERE pa.revoked_at IS NULL ORDER BY pa.granted_at`
      );
      return rows.length === 0
        ? 'No active platform grants.'
        : rows.map((r) => `${r.email}  granted ${r.granted_at.toISOString()}`).join('\n');
    }

    const email = (argValue(argv, 'email') ?? '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw new Error('A valid --email is required.');

    if (command === 'grant') {
      const { rows } = await db.query<{ id: number; role: string; status: string; password_hash: string }>(
        'SELECT id, role, status, password_hash FROM users WHERE email = $1',
        [email]
      );
      const target = rows[0];
      if (!target) throw new Error('No account with this email exists. Nothing was changed.');
      if (target.role !== 'admin') throw new Error('Only a college administrator account can receive platform access.');
      if (target.status !== 'active') throw new Error('This account is disabled. Nothing was changed.');

      const password = await readPassword(`Current password for ${email}: `);
      if (!(await verifyPassword(password, target.password_hash))) {
        throw new Error('The password does not match this account. Nothing was changed.');
      }

      return await withTransaction(db, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GRANT_LOCK_KEY]);
        await lockVerifiedAdministrator(client, target.id, target.password_hash);
        const granted = await client.query<{ user_id: number }>(
          `INSERT INTO platform_admins (user_id) VALUES ($1)
           ON CONFLICT (user_id) DO UPDATE SET revoked_at = NULL, granted_at = now()
             WHERE platform_admins.revoked_at IS NOT NULL
           RETURNING user_id`,
          [target.id]
        );
        if (granted.rowCount === 0) return `${email} already has active platform access. Nothing was changed.`;
        await invalidatePendingEnrollment(client, target.id);
        const revoked = await revokeAllUserSessions(client, target.id);
        await auditPlatform(client, null, 'platform_admin.granted', 'user', target.id, { operator: 'cli', revokedSessions: revoked });
        return `Platform access granted to ${email}. ${revoked} existing session(s) were signed out.`;
      });
    }

    if (command === 'revoke') {
      if (argValue(argv, 'confirm') !== email) {
        throw new Error('Revoking platform access needs --confirm with the same email. Nothing was changed.');
      }
      return await withTransaction(db, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GRANT_LOCK_KEY]);
        const { rows: [target] } = await client.query<{ id: number }>('SELECT id FROM users WHERE email = $1 FOR UPDATE', [email]);
        if (!target) throw new Error('No account with this email exists. Nothing was changed.');
        const grant = await client.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [target.id]);
        if (!grant.rowCount) return `${email} has no active platform access. Nothing was changed.`;
        const other = await client.query(
          `SELECT 1 FROM platform_admins pa JOIN users u ON u.id = pa.user_id
            WHERE pa.user_id <> $1 AND pa.revoked_at IS NULL AND u.role = 'admin'
              AND u.status = 'active' AND NOT u.must_change_password LIMIT 1`, [target.id]);
        if (!other.rowCount) {
          throw new Error('This is the last active platform administrator. Grant another one first. Nothing was changed.');
        }
        await client.query('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [target.id]);
        await invalidatePendingEnrollment(client, target.id);
        const revoked = await revokeAllUserSessions(client, target.id);
        await auditPlatform(client, null, 'platform_admin.revoked', 'user', target.id, { operator: 'cli', revokedSessions: revoked });
        return `Platform access revoked for ${email}. ${revoked} session(s) were signed out.`;
      });
    }

    if (command === 'enroll-authorize') {
      // Issues the one-time code that the account needs to start authenticator enrollment. Without it, a
      // password alone cannot start enrollment. The code is bound to this account, lasts 15 minutes, is
      // spent when enrollment completes, and is shown only once here. Only the hash is stored.
      if (argValue(argv, 'confirm') !== email) {
        throw new Error('Issuing an enrollment code needs --confirm with the same email. Nothing was changed.');
      }
      const { rows: [target] } = await db.query<{ id: number; role: string; password_hash: string }>(
        'SELECT id, role, password_hash FROM users WHERE email = $1',
        [email]
      );
      if (!target || target.role !== 'admin') throw new Error('No college administrator account has this email. Nothing was changed.');
      const password = await readPassword(`Current password for ${email}: `);
      if (!(await verifyPassword(password, target.password_hash))) {
        throw new Error('The password does not match this account. Nothing was changed.');
      }
      return await withTransaction(db, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GRANT_LOCK_KEY]);
        await lockVerifiedAdministrator(client, target.id, target.password_hash);
        const { rows: active } = await client.query<{ user_id: number }>(
          'SELECT user_id FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL',
          [target.id]
        );
        if (active.length === 0) throw new Error(`${email} has no active platform access. Grant access first. Nothing was changed.`);
        const { rows: [factor] } = await client.query<{ verified: boolean }>(
          'SELECT (verified_at IS NOT NULL) AS verified FROM platform_mfa_factors WHERE user_id = $1 FOR UPDATE',
          [target.id]
        );
        if (factor?.verified) {
          throw new Error(`${email} already has a verified authenticator. Reset it with mfa-reset first. Nothing was changed.`);
        }
        const issued = await issueEnrollmentAuthorization(client, target.id, new Date());
        await auditPlatform(client, null, 'platform_admin.enrollment_authorized', 'user', target.id, {
          operator: 'cli',
          expiresAt: issued.expiresAt.toISOString()
        });
        return [
          `Enrollment code for ${email} (shown once, valid until ${issued.expiresAt.toISOString()}):`,
          issued.token,
          'Enter it on the first sign-in, in the enrollment code field, together with the password.'
        ].join('\n');
      });
    }

    if (command === 'mfa-reset') {
      // Recovery for a lost authenticator. It removes the enrolled factor and recovery codes, signs out every
      // session, and the next sign-in enrolls again. It needs the account's password and an explicit confirmation.
      if (argValue(argv, 'confirm') !== email) {
        throw new Error('Resetting the authenticator needs --confirm with the same email. Nothing was changed.');
      }
      const { rows: [target] } = await db.query<{ id: number; role: string; password_hash: string }>(
        'SELECT id, role, password_hash FROM users WHERE email = $1',
        [email]
      );
      if (!target || target.role !== 'admin') throw new Error('No college administrator account has this email. Nothing was changed.');
      const password = await readPassword(`Current password for ${email}: `);
      if (!(await verifyPassword(password, target.password_hash))) {
        throw new Error('The password does not match this account. Nothing was changed.');
      }
      return await withTransaction(db, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GRANT_LOCK_KEY]);
        await lockVerifiedAdministrator(client, target.id, target.password_hash);
        const grant = await client.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [target.id]);
        if (!grant.rowCount) throw new Error('The account has no active platform access. Nothing was changed.');
        const revoked = await resetFactor(client, target.id);
        await auditPlatform(client, null, 'platform_admin.mfa_reset', 'user', target.id, { operator: 'cli', revokedSessions: revoked });
        return `Authenticator reset for ${email}. ${revoked} session(s) were signed out. Run enroll-authorize before the next sign-in: enrollment needs a one-time code.`;
      });
    }

    throw new Error('Usage: platform-admin <grant|revoke|list|enroll-authorize|mfa-reset> [--email <address>] [--confirm <address>]');
  } finally {
    await db.end();
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  platformAdmin(process.argv.slice(2), process.env)
    .then((message) => console.log(message))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
