import type { Config } from '../config.js';
import { withTransaction, type Db, type Queryable } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { fail } from '../lib/http.js';
import { hashPassword, verifyPassword } from '../lib/passwords.js';
import { randomToken, revokeAllUserSessions, sha256 } from '../lib/sessions.js';

type Purpose = 'setup' | 'reset' | 'verify';

export function requireAccountMail(config: Config) {
  if (!config.accountMail) throw fail(503, 'ACCOUNT_EMAIL_UNAVAILABLE', 'Account email delivery is unavailable.');
  return config.accountMail;
}

export async function newAccountLink(db: Queryable, userId: number, purpose: Purpose) {
  const token = randomToken();
  const { rows: [row] } = await db.query<{ email: string }>(
    `INSERT INTO account_password_links (token_hash, user_id, purpose, email, user_updated_at, expires_at)
     SELECT $1, id, $3, email, updated_at, now() + interval '30 minutes' FROM users WHERE id = $2
     ON CONFLICT (user_id, purpose) DO UPDATE SET token_hash = EXCLUDED.token_hash, email = EXCLUDED.email,
       user_updated_at = EXCLUDED.user_updated_at, expires_at = EXCLUDED.expires_at
     RETURNING email`, [sha256(token), userId, purpose]);
  return { token, email: row!.email, purpose };
}

export type IssuedAccountLink = Awaited<ReturnType<typeof newAccountLink>>;

export async function deliverAccountLink(db: Db, mail: NonNullable<Config['accountMail']>, link: IssuedAccountLink) {
  const url = new URL('/account/email-link', mail.origin);
  url.hash = new URLSearchParams({ token: link.token, purpose: link.purpose }).toString();
  const action = link.purpose === 'verify' ? 'Verify your recovery email'
    : link.purpose === 'setup' ? 'Set up your CampusBus password' : 'Reset your CampusBus password';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      headers: { authorization: `Bearer ${mail.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: mail.from,
        to: [link.email],
        subject: action,
        text: `${action} using this single-use link within 30 minutes:\n\n${url.href}\n\nIf you did not expect this message, you can ignore it.`
      })
    });
    if (res.ok) return;
  } catch {
    // Provider error bodies and exceptions can reflect credentials. Use a fixed error message.
  }
  await db.query('DELETE FROM account_password_links WHERE token_hash = $1', [sha256(link.token)]);
  throw fail(502, 'ACCOUNT_EMAIL_DELIVERY_FAILED', 'The email provider could not accept the link. Try sending a new link from the account.');
}

export async function beginEmailVerification(db: Db, userId: number, password: string): Promise<IssuedAccountLink | null> {
  const { rows: [current] } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!current || !await verifyPassword(password, current.password_hash)) {
    throw fail(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
  }
  return withTransaction(db, async (c) => {
    const { rows: [account] } = await c.query<{ verified: boolean | null }>(
      "SELECT recovery_email_verified_address = email AS verified FROM users WHERE id = $1 AND password_hash = $2 AND status = 'active' FOR UPDATE",
      [userId, current.password_hash]);
    if (!account) throw fail(401, 'INVALID_CREDENTIALS', 'Your credentials have changed.');
    return account.verified ? null : newAccountLink(c, userId, 'verify');
  });
}

export async function consumeAccountLink(db: Db, token: string, purpose: Purpose, password?: string) {
  const hash = sha256(token);
  const badLink = () => fail(400, 'INVALID_ACCOUNT_LINK', 'This account link is invalid or expired. Request a new link.');
  const probe = await db.query<{ user_id: number }>(
    'SELECT user_id FROM account_password_links WHERE token_hash = $1 AND purpose = $2 AND expires_at > now()', [hash, purpose]);
  if (!probe.rows[0]) throw badLink();
  const userId = probe.rows[0].user_id;
  const passwordHash = password === undefined ? null : await hashPassword(password);
  return withTransaction(db, async (c) => {
    const { rows: [account] } = await c.query<{ college_id: number; password_setup_pending: boolean; verified: boolean | null }>(
      `SELECT u.college_id, u.password_setup_pending, u.recovery_email_verified_address = u.email AS verified
       FROM users u JOIN colleges col ON col.id = u.college_id
       WHERE u.id = $1 AND u.status = 'active' AND col.status = 'active' FOR SHARE OF col FOR UPDATE OF u`, [userId]);
    if (!account ||
        (purpose === 'setup' && !account.password_setup_pending) ||
        (purpose === 'reset' && !account.verified)) throw badLink();
    if (purpose !== 'verify') {
      const grant = await c.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      if (grant.rowCount) throw badLink();
    }
    const used = await c.query(
      `DELETE FROM account_password_links l USING users u
       WHERE l.token_hash = $1 AND l.purpose = $2 AND l.user_id = u.id
         AND l.expires_at > now() AND l.email = u.email AND l.user_updated_at = u.updated_at`, [hash, purpose]);
    if (!used.rowCount) throw badLink();
    if (purpose === 'verify') {
      await c.query('UPDATE users SET recovery_email_verified_address = email WHERE id = $1', [userId]);
      await auditPlatform(c, userId, 'account.recovery_email_verified', 'user', userId, { collegeId: account.college_id });
      return null;
    }
    await c.query(
      `UPDATE users SET password_hash = $2, must_change_password = false, password_setup_pending = false,
         recovery_email_verified_address = email, password_changed_at = now(), updated_at = now()
       WHERE id = $1`, [userId, passwordHash]);
    await c.query('DELETE FROM account_password_links WHERE user_id = $1', [userId]);
    const revokedSessions = await revokeAllUserSessions(c, userId);
    await auditPlatform(c, userId, purpose === 'setup' ? 'account.password_setup' : 'account.password_reset', 'user', userId, {
      collegeId: account.college_id, revokedSessions
    });
    return userId;
  });
}
