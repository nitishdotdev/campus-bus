import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../config.js';
import { createPool, withTransaction } from '../db.js';
import { verifyPassword } from '../lib/passwords.js';
import { auditPlatform } from '../lib/audit.js';
import { revokeAllUserSessions } from '../lib/sessions.js';
import { resetFactor } from '../lib/platformMfa.js';
import { isEntrypoint } from '../lib/entry.js';

/**
 * Operator-run platform administration. There is no public route for this.
 *
 *   grant   --email <address>            Grants platform access to an existing administrator.
 *   revoke  --email <address> --confirm <address>   Removes platform access. Refuses the last grant.
 *   list                                 Lists active grants (no secrets).
 *   mfa-reset --email <address> --confirm <address>  Removes the authenticator and recovery codes after a password check.
 *
 * Granting asks for the account's own password at a hidden prompt. That proves control of the
 * account. The password hash is never read for writing, changed or printed. Both changes revoke the
 * account's sessions, write an audit row, and run in one transaction. Nothing runs at startup, and
 * nothing is granted from an email match alone.
 */

/** Transaction-scoped lock that serializes every grant and revocation. */
const GRANT_LOCK_KEY = 'campusbus.platform_admins';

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
        // Re-read under the lock. A password change or disable since the check above wins.
        const { rows: [current] } = await client.query<{ password_hash: string; status: string }>(
          'SELECT password_hash, status FROM users WHERE id = $1 FOR UPDATE',
          [target.id]
        );
        if (!current || current.password_hash !== target.password_hash || current.status !== 'active') {
          throw new Error('The account changed during the grant. Nothing was changed. Run it again.');
        }
        const granted = await client.query<{ user_id: number }>(
          `INSERT INTO platform_admins (user_id) VALUES ($1)
           ON CONFLICT (user_id) DO UPDATE SET revoked_at = NULL, granted_at = now()
             WHERE platform_admins.revoked_at IS NOT NULL
           RETURNING user_id`,
          [target.id]
        );
        if (granted.rowCount === 0) return `${email} already has active platform access. Nothing was changed.`;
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
        const { rows: [target] } = await client.query<{ id: number }>('SELECT id FROM users WHERE email = $1', [email]);
        if (!target) throw new Error('No account with this email exists. Nothing was changed.');
        const { rows: active } = await client.query<{ user_id: number }>(
          'SELECT user_id FROM platform_admins WHERE revoked_at IS NULL FOR UPDATE'
        );
        if (!active.some((r) => r.user_id === target.id)) return `${email} has no active platform access. Nothing was changed.`;
        if (active.length <= 1) {
          throw new Error('This is the last active platform administrator. Grant another one first. Nothing was changed.');
        }
        await client.query('UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [target.id]);
        const revoked = await revokeAllUserSessions(client, target.id);
        await auditPlatform(client, null, 'platform_admin.revoked', 'user', target.id, { operator: 'cli', revokedSessions: revoked });
        return `Platform access revoked for ${email}. ${revoked} session(s) were signed out.`;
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
      const revoked = await resetFactor(db, target.id);
      await auditPlatform(db, null, 'platform_admin.mfa_reset', 'user', target.id, { operator: 'cli', revokedSessions: revoked });
      return `Authenticator reset for ${email}. ${revoked} session(s) were signed out. The next sign-in enrolls a new authenticator.`;
    }

    throw new Error('Usage: platform-admin <grant|revoke|list|mfa-reset> [--email <address>] [--confirm <address>]');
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
