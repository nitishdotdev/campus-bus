import type { Db } from '../db.js';
import { analyticsRange, platformAnalytics } from './platformAnalytics.js';

/** The optional clock is evaluated only by the caller, never from an HTTP request. */
export async function advanceFounderReportSchedule(db: Db, now?: Date): Promise<void> {
  // The 06:00 IST cutoff is eligible after startup, not a delivery commitment.
  await db.query(`
    INSERT INTO public.founder_report_schedule (singleton, through_date)
    VALUES (TRUE, ((COALESCE($1::timestamptz, statement_timestamp()) AT TIME ZONE 'Asia/Kolkata') - interval '6 hours')::date - 1)
    ON CONFLICT (singleton) DO UPDATE
      SET through_date = EXCLUDED.through_date, scheduled_at = statement_timestamp()
      WHERE founder_report_schedule.through_date < EXCLUDED.through_date`, [now ?? null]);
}

export async function readScheduledFounderReport(
  db: Db, exclusions: readonly number[], includeEngagement: boolean
) {
  const { rows } = await db.query<{ start: string; end: string; scheduledAt: Date }>(`
    SELECT to_char(through_date - 6, 'YYYY-MM-DD') AS start,
           to_char(through_date, 'YYYY-MM-DD') AS end,
           scheduled_at AS "scheduledAt"
    FROM public.founder_report_schedule WHERE singleton = TRUE`);
  const row = rows[0];
  if (!row) return { status: 'pending' as const };
  return {
    status: 'available' as const,
    scheduledAt: row.scheduledAt,
    snapshot: await platformAnalytics(db, analyticsRange({ start: row.start, end: row.end }), exclusions, includeEngagement)
  };
}
