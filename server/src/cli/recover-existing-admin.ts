import { z } from 'zod';
import { createPool, withTransaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN } from '../lib/passwords.js';
import { revokeAllUserSessions, sha256 } from '../lib/sessions.js';

const TARGET_ID = 1;
const RECOVERY_EVENT = 'admin.recovered';
const KNOWN_ACTIONS = new Set([
  'driver.created', 'user.active', 'user.disabled', 'user.temporary_password_issued', 'user.password_changed',
  'bus.created', 'bus.updated', 'route.created', 'route.updated', 'route.stops_replaced', 'route.schedules_replaced',
  'assignment.created', 'assignment.ended', 'incident.resolved', 'announcement.created', 'announcement.updated'
]);
class RecoveryBlocked extends Error {}

function databaseIdentity(value: string): string {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new RecoveryBlocked('Expected a PostgreSQL connection string.');
  }
  const hostname = url.hostname.replace(/-pooler(?=\.)/, '');
  return `${hostname}:${url.port || 5432}${url.pathname}`;
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_REPOSITORY !== 'nitishdotdev/campus-bus' ||
      process.env.GITHUB_ACTOR !== 'nitishdotdev') {
    throw new RecoveryBlocked('Run this workflow manually as the repository owner from main.');
  }
  const email = process.env.SMOKE_EMAIL?.trim().toLowerCase() ?? '';
  if (!z.email().max(254).safeParse(email).success) {
    throw new RecoveryBlocked('The production SMOKE_EMAIL secret is missing or invalid.');
  }
  const databaseUrl = process.env.RECOVERY_DATABASE_URL;
  if (!databaseUrl) throw new RecoveryBlocked('The database secret for this recovery step is missing.');

  const recover = process.env.RECOVERY_APPROVED === 'true';
  let passwordHash: string | undefined;
  if (recover) {
    const readOnlyUrl = process.env.RECOVERY_AUDIT_DATABASE_URL;
    if (!readOnlyUrl || databaseIdentity(databaseUrl) !== databaseIdentity(readOnlyUrl)) {
      throw new RecoveryBlocked('The recovery and audit credentials must reference the same production database.');
    }
    const password = process.env.SMOKE_PASSWORD ?? '';
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      throw new RecoveryBlocked('The production SMOKE_PASSWORD does not meet the application password length policy.');
    }
    if (!/^[a-f0-9]{64}$/.test(process.env.RECOVERY_FINGERPRINT ?? '')) {
      throw new RecoveryBlocked('Explicit approval requires the fingerprint from a successful account preflight.');
    }
    passwordHash = await hashPassword(password);
  }

  const db = createPool({ databaseUrl, databaseSsl: true });
  try {
    await withTransaction(db, async (client) => {
      await client.query(recover ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE' :
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query('SET LOCAL search_path TO public');
      const { rows: [target] } = await client.query<{
        email: string; role: string; status: string; updated_at: Date;
      }>(
        `SELECT email, role, status, updated_at FROM users WHERE id = $1 ${recover ? 'FOR UPDATE' : ''}`,
        [TARGET_ID]
      );
      if (!target || target.role !== 'admin') throw new RecoveryBlocked('ID 1 does not identify an existing administrator.');

      const { rows: [history] } = await client.query<{
        recovered: boolean; bootstrapped: boolean; admin_actions: number;
      }>(`
        SELECT COALESCE(bool_or(action = $2 AND entity = 'user' AND entity_id = $3), false) AS recovered,
               COALESCE(bool_or(action = 'admin.bootstrapped' AND entity = 'user' AND entity_id = $3), false) AS bootstrapped,
               count(*) FILTER (WHERE actor_id = $1)::int AS admin_actions
          FROM audit_events
         WHERE actor_id = $1 OR (entity = 'user' AND entity_id = $3)`,
        [TARGET_ID, RECOVERY_EVENT, String(TARGET_ID)]
      );
      if (history?.recovered) throw new RecoveryBlocked('This one-time recovery was already completed.');
      if (target.status !== 'disabled') throw new RecoveryBlocked('ID 1 is not in the expected disabled state.');

      const { rows: [conflict] } = await client.query(
        'SELECT EXISTS (SELECT 1 FROM users WHERE email = $1 AND id <> $2) AS occupied', [email, TARGET_ID]
      );
      if (conflict?.occupied) throw new RecoveryBlocked('The intended email is assigned to another account.');

      const testAddress = /(?:@(?:example\.(?:com|net|org))$|\.(?:test|invalid)$)/.test(target.email);
      console.log(`ID 1 is a disabled administrator. Bootstrap event: ${Boolean(history?.bootstrapped)}. Reserved test address: ${testAddress}.`);
      console.log(`Recorded actions performed by ID 1: ${history?.admin_actions ?? 0}. Intended email is available.`);
      if (!history?.bootstrapped && !testAddress) {
        throw new RecoveryBlocked('The account has neither a bootstrap event nor a reserved test address.');
      }
      const { rows: actions } = await client.query<{ action: string; count: number; first: Date; last: Date; latest_id: string }>(
        `SELECT action, count(*)::int AS count, min(created_at) AS first, max(created_at) AS last, max(id)::text AS latest_id
           FROM audit_events WHERE actor_id = $1 GROUP BY action ORDER BY action`, [TARGET_ID]
      );
      for (const action of actions) {
        const label = KNOWN_ACTIONS.has(action.action) ? action.action : 'Other audit action';
        console.log(`${label}: ${action.count} from ${action.first.toISOString()} to ${action.last.toISOString()}.`);
      }
      const { rows: [disabled] } = await client.query<{ created_at: Date; actor_recorded: boolean; reason_recorded: boolean }>(
        `SELECT created_at, actor_id IS NOT NULL AS actor_recorded,
                NULLIF(BTRIM(meta->>'reason'), '') IS NOT NULL AS reason_recorded
           FROM audit_events WHERE entity = 'user' AND entity_id = $1 AND action = 'user.disabled'
          ORDER BY created_at DESC, id DESC LIMIT 1`, [String(TARGET_ID)]
      );
      console.log(disabled
        ? `Last disable event: ${disabled.created_at.toISOString()}. Actor recorded: ${disabled.actor_recorded}. Reason recorded: ${disabled.reason_recorded}.`
        : 'No disable event was recorded for ID 1.');
      const fingerprint = sha256(JSON.stringify([
        target.updated_at.toISOString(), target.email, email, testAddress, history, actions, disabled ?? null
      ]));
      if (!passwordHash) {
        if (actions.length) console.log('Applying recovery also requires explicit operator approval of the recorded activity.');
        console.log(`Recovery preflight fingerprint: ${fingerprint}`);
        return;
      }
      if (fingerprint !== process.env.RECOVERY_FINGERPRINT) {
        throw new RecoveryBlocked('The approved preflight no longer matches. Run preflight again.');
      }
      if (actions.length && process.env.RECOVERY_HISTORY_APPROVED !== 'true') {
        throw new RecoveryBlocked('Explicit approval of the recorded activity is required.');
      }

      const sessions = await revokeAllUserSessions(client, TARGET_ID);
      const tickets = await client.query(
        'DELETE FROM socket_tickets t USING sessions s WHERE t.session_token_hash = s.token_hash AND s.user_id = $1',
        [TARGET_ID]
      );
      const result = await client.query(`
        UPDATE users SET email = $1, password_hash = $2, status = 'active',
                         must_change_password = false, updated_at = now()
         WHERE id = $3 AND role = 'admin' AND status = 'disabled'`, [email, passwordHash, TARGET_ID]);
      if (result.rowCount !== 1) throw new RecoveryBlocked('The target administrator changed during recovery.');
      await audit(client, null, RECOVERY_EVENT, 'user', TARGET_ID, {
        previousStatus: 'disabled', status: 'active', emailChanged: target.email !== email,
        passwordRehashed: true, mustChangePassword: false, sessionsRevoked: sessions,
        historicalActionsReviewed: actions.length > 0,
        ticketsRevoked: tickets.rowCount ?? 0, workflowRunId: process.env.GITHUB_RUN_ID, approvedBy: process.env.GITHUB_ACTOR
      });
    });
    console.log(recover ? 'Administrator ID 1 recovered. Recovery is now consumed.' : 'Preflight completed without changes.');
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof RecoveryBlocked ? error.message : 'Recovery stopped. Check database access, TLS and schema grants.');
  process.exitCode = 1;
});
