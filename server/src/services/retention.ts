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
  // The latest accepted fix is copied into two operational projections. Clearing only
  // the history table would retain the final precise location of an idle bus indefinitely.
  await db.query(
    `UPDATE trips SET last_lat = NULL, last_lng = NULL, last_accuracy_m = NULL,
       candidate_index = NULL, candidate_since = NULL
     WHERE last_lat IS NOT NULL AND last_recorded_at < now() - ($1::int * interval '1 day')`, [retentionDays]
  );
  await db.query(
    `UPDATE bus_live SET lat = NULL, lng = NULL, accuracy_m = NULL, heading_deg = NULL, speed_mps = NULL,
       received_at = NULL, recorded_at = NULL, version = version + 1, updated_at = now()
     WHERE received_at < now() - ($1::int * interval '1 day')`, [retentionDays]
  );
  const sessions = await db.query(
    'DELETE FROM sessions WHERE expires_at < now() - interval \'1 day\' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval \'1 day\')'
  );
  await db.query(
    "DELETE FROM chat_messages m USING colleges c WHERE c.id = m.college_id AND m.created_at < now() - c.chat_retention_days * interval '1 day'"
  );
  await db.query('DELETE FROM student_invitations WHERE expires_at <= now()');
  await db.query('DELETE FROM socket_tickets WHERE expires_at <= now()');
  return { telemetry: telemetry.rowCount ?? 0, sessions: sessions.rowCount ?? 0 };
}
