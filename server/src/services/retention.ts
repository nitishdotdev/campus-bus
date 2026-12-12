import type { Db } from '../db.js';

/**
 * Deletes raw telemetry older than the retention window and expired or revoked
 * sessions. Trips, incidents and audit events are kept. Returns the rows removed.
 */
export async function purgeExpired(db: Db, retentionDays: number): Promise<{ telemetry: number; sessions: number }> {
  const telemetry = await db.query(
    "DELETE FROM telemetry_samples WHERE received_at < now() - ($1::int * interval '1 day')",
    [retentionDays]
  );
  const sessions = await db.query(
    'DELETE FROM sessions WHERE expires_at < now() - interval \'1 day\' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval \'1 day\')'
  );
  await db.query(
    "DELETE FROM chat_messages m USING colleges c WHERE c.id = m.college_id AND m.created_at < now() - c.chat_retention_days * interval '1 day'"
  );
  await db.query('DELETE FROM student_invitations WHERE expires_at <= now()');
  await db.query('DELETE FROM socket_tickets WHERE expires_at <= now()');
  await db.query('DELETE FROM account_password_links WHERE expires_at <= now()');
  await db.query("DELETE FROM password_recovery WHERE last_issued_at < now() - interval '1 day'");
  return { telemetry: telemetry.rowCount ?? 0, sessions: sessions.rowCount ?? 0 };
}
