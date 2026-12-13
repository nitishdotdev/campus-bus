import type { Config } from '../config.js';
import { withTransaction, type Db } from '../db.js';
import { logger } from '../lib/logger.js';

const MAX_WRITES_IN_FLIGHT = 2;
const pending = new Set<number>();
type CollectConfig = Pick<Config, 'analyticsActivityEnabled' | 'analyticsExcludedAccountIds'>;

export function activityEnabled(config: CollectConfig): boolean {
  return config.analyticsActivityEnabled === true && !!config.analyticsExcludedAccountIds?.length;
}

/**
 * Only call after a confirmed role-specific action. An independent best-effort
 * write must never gate route saving, trip starts, or other core functionality.
 */
export function observeMeaningfulActivity(
  db: Db, config: CollectConfig, actor: { id: number; role: string }
): void {
  if (!activityEnabled(config) || config.analyticsExcludedAccountIds?.includes(actor.id) ||
      (actor.role !== 'student' && actor.role !== 'driver') ||
      pending.has(actor.id) || pending.size >= MAX_WRITES_IN_FLIGHT) return;
  pending.add(actor.id);
  void Promise.resolve().then(() => withTransaction(db, async (client) => {
    await client.query("SET LOCAL statement_timeout = '500ms'");
    await client.query(
      `INSERT INTO public.meaningful_activity_days (user_id, active_on, role)
       SELECT u.id, (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date, u.role
       FROM public.users u JOIN public.colleges c ON c.id = u.college_id AND c.status = 'active'
       WHERE u.id = $1 AND u.status = 'active' AND u.role = $2
         AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
       ON CONFLICT DO NOTHING`,
      [actor.id, actor.role]
    );
  })).catch(() => {
    // Never log a user, the SQL error, request details, or credentials.
    logger.warn({ event: 'analytics_activity_write_failed' }, 'activity recording unavailable');
  }).finally(() => pending.delete(actor.id));
}

export interface ActivitySummary {
  firstRecordedOn: string | null;
  retainedSince: string;
  windowEnd: string;
  dailyActiveUsers: number | null;
  weeklyActiveUsers: number | null;
  monthlyActiveUsers: number | null;
  weeklyActiveStudents: number | null;
  firstObservedAccounts: number | null;
  retention: {
    snapshotThrough: string;
    firstEligibleCohortDay: string | null;
    returns: Array<{ day: 1 | 7 | 30; eligibleAccounts: number; returnedAccounts: number }>;
  };
}

/**
 * DAU/WAU/MAU are rolling windows ending on the selected IST day and
 * cover only instrumented actions. Null means there is no evidence for the full
 * window. First observation is within retained data, not lifetime activation.
 */
export const ACTIVITY_SUMMARY_SQL = `
WITH settings AS (
  SELECT $1::date AS starts, $2::date AS ends,
         (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 90 AS cutoff,
         LEAST($2::date, (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 1) AS closed_through
), eligible AS MATERIALIZED (
  SELECT a.user_id, a.active_on, a.role
  FROM public.meaningful_activity_days a CROSS JOIN settings
  WHERE a.active_on BETWEEN cutoff AND ends AND a.user_id <> ALL($3::bigint[])
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = a.user_id AND p.revoked_at IS NULL)
), availability AS (
  SELECT min(active_on) AS first_recorded FROM eligible
), first_seen AS (
  SELECT e.user_id, min(e.active_on) AS day
  FROM eligible e GROUP BY e.user_id
), cohort AS (
  SELECT f.user_id, f.day
  FROM first_seen f CROSS JOIN settings
  WHERE f.day BETWEEN starts AND closed_through
), return_counts AS (
  SELECT horizon.offset_days,
         count(c.user_id) AS eligible_accounts,
         count(c.user_id) FILTER (WHERE EXISTS (
           SELECT 1 FROM public.meaningful_activity_days a
           WHERE a.user_id = c.user_id AND a.active_on = c.day + horizon.offset_days
         )) AS returned_accounts
  FROM (VALUES (1), (7), (30)) AS horizon(offset_days)
  CROSS JOIN settings
  LEFT JOIN cohort c ON c.day + horizon.offset_days <= closed_through
  GROUP BY horizon.offset_days
)
SELECT jsonb_build_object(
  'firstRecordedOn', to_char(first_recorded, 'YYYY-MM-DD'),
  'retainedSince', to_char(cutoff, 'YYYY-MM-DD'),
  'windowEnd', to_char(ends, 'YYYY-MM-DD'),
  'dailyActiveUsers', CASE WHEN first_recorded <= ends
    THEN (SELECT count(DISTINCT user_id) FROM eligible WHERE active_on = ends) END,
  'weeklyActiveUsers', CASE WHEN first_recorded <= ends - 6
    THEN (SELECT count(DISTINCT user_id) FROM eligible WHERE active_on BETWEEN ends - 6 AND ends) END,
  'monthlyActiveUsers', CASE WHEN first_recorded <= ends - 29
    THEN (SELECT count(DISTINCT user_id) FROM eligible WHERE active_on BETWEEN ends - 29 AND ends) END,
  'weeklyActiveStudents', CASE WHEN first_recorded <= ends - 6
    THEN (SELECT count(DISTINCT user_id) FROM eligible WHERE role = 'student' AND active_on BETWEEN ends - 6 AND ends) END,
  'firstObservedAccounts', CASE WHEN first_recorded <= starts
    THEN (SELECT count(*) FROM first_seen WHERE day BETWEEN starts AND ends) END,
  'retention', jsonb_build_object(
    'snapshotThrough', to_char(closed_through, 'YYYY-MM-DD'),
    'firstEligibleCohortDay', (SELECT to_char(min(day), 'YYYY-MM-DD') FROM cohort),
    'returns', (SELECT jsonb_agg(jsonb_build_object(
      'day', offset_days, 'eligibleAccounts', eligible_accounts, 'returnedAccounts', returned_accounts
    ) ORDER BY offset_days) FROM return_counts)
  )
) AS engagement
FROM settings CROSS JOIN availability;
`;
