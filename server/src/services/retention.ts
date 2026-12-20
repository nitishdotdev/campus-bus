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
  // Stop timing evidence is trip-linked. Keep it no longer than raw
  // observations, even if operators configure an extended raw retention.
  await db.query(
    // A retained duration also reveals its origin time by subtraction.
    // Clear the crossing edge when its origin falls outside the window.
    `WITH cutoff AS (SELECT now() - LEAST($1::int, 60) * interval '1 day' AS at),
          expired AS (
            DELETE FROM public.trip_stop_arrivals
             WHERE arrived_at < (SELECT at FROM cutoff)
             RETURNING trip_id, position
          )
     UPDATE public.trip_stop_arrivals a
        SET previous_stop_id = NULL, segment_seconds = NULL, previous_dwell_seconds = NULL
       FROM expired e
      WHERE a.trip_id = e.trip_id AND a.position = e.position + 1
        AND a.arrived_at >= (SELECT at FROM cutoff) AND a.previous_stop_id IS NOT NULL`,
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
  // Batch maintenance to avoid a long write lock during the first cleanup.
  await db.query(
    "DELETE FROM public.product_feedback WHERE id IN (SELECT id FROM public.product_feedback WHERE created_at <= now() - (CASE WHEN withdrawn_at IS NULL THEN 90 ELSE 1 END) * interval '1 day' ORDER BY created_at, id LIMIT 1000)"
  );
  await db.query(`
    DELETE FROM public.analytics_feature_days WHERE (user_id, grant_id, active_on, feature) IN (
      SELECT user_id, grant_id, active_on, feature FROM public.analytics_feature_days
      WHERE active_on < (now() AT TIME ZONE 'Asia/Kolkata')::date - 90
      ORDER BY active_on LIMIT 1000
    )`);
  await db.query(`
    DELETE FROM public.meaningful_activity_days WHERE (user_id, active_on, role) IN (
      SELECT user_id, active_on, role FROM public.meaningful_activity_days
      WHERE active_on < (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 90
      ORDER BY active_on, user_id, role LIMIT 1000
    )`);
  await db.query(`
    DELETE FROM public.analytics_campaign_attribution WHERE (user_id, grant_id) IN (
      SELECT user_id, grant_id FROM public.analytics_campaign_attribution
      WHERE first_seen_on < (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 29
      ORDER BY first_seen_on LIMIT 1000
    )`);
  return { telemetry: telemetry.rowCount ?? 0, sessions: sessions.rowCount ?? 0 };
}
