import { z } from 'zod';
import { withTransaction, type Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { ACTIVITY_SUMMARY_SQL, type ActivitySummary } from './meaningfulActivity.js';

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
const TIMEZONE = 'Asia/Kolkata' as const;
const rangeQuery = z.strictObject({ start: z.iso.date().optional(), end: z.iso.date().optional() });

export interface AnalyticsRange {
  start: string;
  end: string;
  timezone: typeof TIMEZONE;
}

interface AnalyticsCounts {
  asOf: string;
  users: {
    total: number;
    activeAccounts: number;
    registrations: number;
    studentEnrollmentPaths: { publicDirectory: number; invitation: number; unknown: number };
    byRole: { student: number; driver: number; admin: number };
  };
  colleges: { total: number; activeStatus: number; operationallyActive: number };
  buses: { total: number; inService: number; running: number };
  trips: { active: number; started: number; completed: number };
  operations: {
    classifiedTripEndings: number;
    administrativelyEndedTrips: number;
    unclassifiedTripEndings: number;
    newlyRegisteredColleges: number;
    newlyRegisteredCollegesWithCompletedTrip: number;
  };
  daily: Array<{ date: string; registrations: number; tripsStarted: number; tripsCompleted: number }>;
}

const isoDay = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const dayTimestamp = (day: string) => Date.parse(day + 'T00:00:00Z');

export function analyticsRange(query: unknown, now = new Date()): AnalyticsRange {
  const { start, end } = parseBody(rangeQuery, query);
  const today = isoDay(now.getTime() + IST_OFFSET_MS);
  if (start === undefined && end === undefined) {
    return { start: isoDay(dayTimestamp(today) - 6 * DAY_MS), end: today, timezone: TIMEZONE };
  }
  if (!start || !end || start < '2000-01-01' || end > today || start > end ||
      dayTimestamp(end) - dayTimestamp(start) >= 90 * DAY_MS) {
    throw fail(400, 'INVALID_ANALYTICS_RANGE', 'Choose a date range of 1–90 days ending today or earlier.');
  }
  return { start, end, timezone: TIMEZONE };
}

/*
 * Platform data only. Exclude simulated trips, known fixture drivers and accounts
 * with an active platform grant. These are operational inventory/account counts,
 * not behavioral product-adoption metrics. Historic administrative/unclassified
 * endings are not counted as completed trips.
 */
const COUNTS_SQL = `
WITH bounds AS (
  SELECT $1::date AS first_day, $2::date AS last_day,
         ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS starts_at,
         (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS ends_at
), eligible_users AS MATERIALIZED (
  SELECT u.role, u.status, u.created_at, u.student_enrollment_method
  FROM public.users u
  WHERE u.id <> ALL($3::bigint[])
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = u.id)
    -- An account created before or during exclusion is never reclassified as
    -- organic signup merely because an operator later removes the rule.
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusion_audit x
      WHERE x.subject_account_id = u.id AND x.changed_at >= u.created_at)
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
), users_daily AS (
  SELECT (u.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS n
  FROM eligible_users u CROSS JOIN bounds
  WHERE u.created_at >= starts_at AND u.created_at < ends_at
  GROUP BY 1
), production_trips AS MATERIALIZED (
  SELECT t.bus_id, t.college_id, t.status, t.started_at, t.ended_at, t.end_reason
  FROM public.trips t CROSS JOIN bounds
  WHERE t.source = 'production' AND t.driver_id <> ALL($3::bigint[])
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = t.driver_id)
    -- Do not revive old test trips or their later completions on re-inclusion.
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusion_audit x
      WHERE x.subject_account_id = t.driver_id AND x.changed_at >= t.started_at)
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = t.driver_id AND p.revoked_at IS NULL)
    AND (t.status = 'active' OR (t.started_at >= starts_at AND t.started_at < ends_at)
         OR (t.status = 'ended' AND t.ended_at >= starts_at AND t.ended_at < ends_at))
), ended_in_period AS MATERIALIZED (
  SELECT t.college_id, t.ended_at, t.end_reason
  FROM production_trips t CROSS JOIN bounds
  WHERE t.status = 'ended' AND t.ended_at >= starts_at AND t.ended_at < ends_at
), newly_registered_colleges AS MATERIALIZED (
  SELECT c.id, c.created_at FROM public.colleges c CROSS JOIN bounds
  WHERE c.created_at >= starts_at AND c.created_at < ends_at
), started_daily AS (
  SELECT (t.started_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS n
  FROM production_trips t CROSS JOIN bounds
  WHERE t.started_at >= starts_at AND t.started_at < ends_at
  GROUP BY 1
), completed_daily AS (
  SELECT (t.ended_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*) AS n
  FROM production_trips t CROSS JOIN bounds
  WHERE t.status = 'ended' AND t.end_reason = 'completed'
    AND t.ended_at >= starts_at AND t.ended_at < ends_at
  GROUP BY 1
), days AS (
  SELECT first_day + series.day_number AS day
  FROM bounds CROSS JOIN LATERAL generate_series(0, last_day - first_day) AS series(day_number)
)
SELECT jsonb_build_object(
  'asOf', to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'users', (
    SELECT jsonb_build_object(
      'total', count(*),
      'activeAccounts', count(*) FILTER (WHERE status = 'active'),
      'registrations', COALESCE((SELECT sum(n) FROM users_daily), 0),
      'studentEnrollmentPaths', (SELECT jsonb_build_object(
        'publicDirectory', count(*) FILTER (WHERE student_enrollment_method = 'self_declared'),
        'invitation', count(*) FILTER (WHERE student_enrollment_method = 'invitation'),
        'unknown', count(*) FILTER (WHERE student_enrollment_method IS NULL OR student_enrollment_method NOT IN ('self_declared', 'invitation'))
      ) FROM eligible_users CROSS JOIN bounds
        WHERE role = 'student' AND created_at >= starts_at AND created_at < ends_at),
      'byRole', jsonb_build_object(
        'student', count(*) FILTER (WHERE role = 'student'),
        'driver', count(*) FILTER (WHERE role = 'driver'),
        'admin', count(*) FILTER (WHERE role = 'admin')
      )
    ) FROM eligible_users
  ),
  'colleges', (
    SELECT jsonb_build_object(
      'total', count(*),
      'activeStatus', count(*) FILTER (WHERE status = 'active'),
      'operationallyActive', (
        SELECT count(DISTINCT t.college_id)
        FROM production_trips t CROSS JOIN bounds
        JOIN public.colleges c ON c.id = t.college_id AND c.status = 'active'
        WHERE t.started_at >= starts_at AND t.started_at < ends_at
      )
    ) FROM public.colleges
  ),
  'buses', (
    SELECT jsonb_build_object(
      'total', count(*),
      'inService', count(*) FILTER (WHERE status = 'active'),
      'running', (SELECT count(DISTINCT bus_id) FROM production_trips WHERE status = 'active')
    ) FROM public.buses WHERE archived_at IS NULL
  ),
  'trips', jsonb_build_object(
    'active', (SELECT count(*) FROM production_trips WHERE status = 'active'),
    'started', COALESCE((SELECT sum(n) FROM started_daily), 0),
    'completed', COALESCE((SELECT sum(n) FROM completed_daily), 0)
  ),
  'operations', (SELECT jsonb_build_object(
    'classifiedTripEndings', count(*) FILTER (WHERE end_reason IN ('completed', 'administrative')),
    'administrativelyEndedTrips', count(*) FILTER (WHERE end_reason = 'administrative'),
    'unclassifiedTripEndings', count(*) FILTER (WHERE end_reason IS NULL),
    'newlyRegisteredColleges', (SELECT count(*) FROM newly_registered_colleges),
    'newlyRegisteredCollegesWithCompletedTrip', (
      SELECT count(*) FROM newly_registered_colleges c
      WHERE EXISTS (SELECT 1 FROM ended_in_period t
        WHERE t.college_id = c.id AND t.ended_at >= c.created_at AND t.end_reason = 'completed')
    )
  ) FROM ended_in_period),
  'daily', (
    SELECT jsonb_agg(jsonb_build_object(
      'date', to_char(days.day, 'YYYY-MM-DD'), 'registrations', COALESCE(u.n, 0),
      'tripsStarted', COALESCE(s.n, 0), 'tripsCompleted', COALESCE(c.n, 0)
    ) ORDER BY days.day)
    FROM days LEFT JOIN users_daily u USING (day)
    LEFT JOIN started_daily s USING (day) LEFT JOIN completed_daily c USING (day)
  )
) AS snapshot;
`;

export async function platformAnalytics(
  db: Db, range: AnalyticsRange, excludedAccountIds?: readonly number[], includeEngagement = false
) {
  const snapshot = await withTransaction(db, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '2000ms'");
    const result = await client.query<{ snapshot: AnalyticsCounts }>(
      COUNTS_SQL, [range.start, range.end, excludedAccountIds ?? []]
    );
    const snapshot = result.rows[0]!.snapshot;
    if (!includeEngagement) return snapshot;
    const activity = await client.query<{ engagement: ActivitySummary }>(
      ACTIVITY_SUMMARY_SQL, [range.start, range.end, excludedAccountIds ?? []]
    );
    return { ...snapshot, engagement: activity.rows[0]!.engagement };
  });
  return {
    ...snapshot,
    range,
    coverage: {
      accountExclusionsConfigured: !!excludedAccountIds?.length,
      engagement: includeEngagement ? 'limited_actions' as const : 'not_collected' as const
    }
  };
}
