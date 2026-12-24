import type { Config } from '../config.js';
import { withTransaction, type Db } from '../db.js';
import { logger } from '../lib/logger.js';

export const ACTIVITY_PURPOSE_VERSION = 3;
const MAX_WRITES_IN_FLIGHT = 2;
const pending = new Set<string>();
const featureRoles = { route_saved: 'student', live_route_requested: 'student', production_trip_started: 'driver', assignment_created: 'admin' } as const;
export type ActivityFeature = keyof typeof featureRoles;
type Feature = ActivityFeature;
type CollectConfig = Pick<Config, 'analyticsActivityEnabled' | 'analyticsExcludedAccountIds'>;

export function activityEnabled(config: CollectConfig): boolean {
  return config.analyticsActivityEnabled === true && !!config.analyticsExcludedAccountIds?.length;
}

/**
 * Only call after a confirmed role-specific action. An independent best-effort
 * write must never gate route saving, trip starts, or other core functionality.
 */
export function observeMeaningfulActivity(
  db: Db, config: CollectConfig, actor: { id: number; role: string },
  feature: Feature = actor.role === 'driver' ? 'production_trip_started' : 'route_saved'
): Promise<void> | undefined {
  const key = `${actor.id}:${feature}`;
  if (!activityEnabled(config) || config.analyticsExcludedAccountIds?.includes(actor.id) ||
      featureRoles[feature] !== actor.role ||
      pending.has(key) || pending.size >= MAX_WRITES_IN_FLIGHT) return;
  const observedAt = new Date();
  pending.add(key);
  return Promise.resolve().then(() => withTransaction(db, async (client) => {
    await client.query("SET LOCAL statement_timeout = '500ms'");
    await client.query('SELECT id FROM public.users WHERE id = $1 FOR UPDATE', [actor.id]);
    await client.query(
      `WITH permitted AS MATERIALIZED (
         SELECT u.id, ($4::timestamptz AT TIME ZONE 'Asia/Kolkata')::date AS active_on, u.role, consent.grant_id
         FROM public.users u JOIN public.colleges c ON c.id = u.college_id AND c.status = 'active'
         JOIN public.analytics_consents consent ON consent.user_id = u.id AND consent.purpose_version = $3
         JOIN public.analytics_eligibility e ON e.user_id = u.id
         AND consent.granted_at >= e.attested_at AND consent.granted_at <= $4::timestamptz
         AND e.expires_at > GREATEST(statement_timestamp(), $4::timestamptz)
         WHERE u.id = $1 AND u.status = 'active' AND u.role = $2
           AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = u.id)
       ), daily AS (
         INSERT INTO public.meaningful_activity_days (user_id, active_on, role, grant_id)
         SELECT id, active_on, role, grant_id FROM permitted
         ON CONFLICT (user_id, active_on, role) DO UPDATE SET grant_id = EXCLUDED.grant_id
         WHERE meaningful_activity_days.grant_id IS NULL
       )
       INSERT INTO public.analytics_feature_days (user_id, active_on, grant_id, feature)
       SELECT id, active_on, grant_id, $5 FROM permitted ON CONFLICT DO NOTHING`,
      [actor.id, actor.role, ACTIVITY_PURPOSE_VERSION, observedAt, feature]
    );
  })).catch(() => {
    // Never log a user, the SQL error, request details, or credentials.
    logger.warn({ event: 'analytics_activity_write_failed' }, 'activity recording unavailable');
  }).finally(() => pending.delete(key));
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
  features: { studentRouteSavers: number | null; studentLiveRouteViewers: number | null;
    driverTripStarters: number | null; collegeAdminAssignmentCreators: number | null };
  acquisition: Array<{ source: string; accounts: number }>;
  signupCohort: {
    activationEligible: number; activatedWithinSevenDays: number;
    returns: Array<{ day: 1 | 7 | 30; eligibleAccounts: number; returnedAccounts: number }>;
  };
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
  SELECT a.user_id, a.active_on, a.role, a.grant_id
  FROM public.meaningful_activity_days a
  JOIN public.analytics_consents consent USING (user_id, grant_id)
  JOIN public.analytics_eligibility e USING (user_id)
  JOIN public.users u ON u.id = a.user_id AND u.status = 'active' AND u.role = a.role
  JOIN public.colleges c ON c.id = u.college_id AND c.status = 'active'
  CROSS JOIN settings
  WHERE a.active_on BETWEEN cutoff AND ends AND a.user_id <> ALL($3::bigint[])
    AND consent.purpose_version = ${ACTIVITY_PURPOSE_VERSION}
    AND consent.granted_at >= e.attested_at AND e.expires_at > statement_timestamp()
    AND a.active_on >= (consent.granted_at AT TIME ZONE 'Asia/Kolkata')::date
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = a.user_id AND p.revoked_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = a.user_id)
), availability AS (
  SELECT min(active_on) AS first_recorded FROM eligible
), first_seen AS (
  SELECT e.user_id, e.grant_id, min(e.active_on) AS day
  FROM eligible e GROUP BY e.user_id, e.grant_id
), cohort AS (
  SELECT f.user_id, f.grant_id, f.day
  FROM first_seen f CROSS JOIN settings
  WHERE f.day BETWEEN starts AND closed_through
), feature_counts AS (
  SELECT count(DISTINCT e.user_id) FILTER (WHERE f.feature = 'route_saved') AS savers,
         count(DISTINCT e.user_id) FILTER (WHERE f.feature = 'live_route_requested') AS viewers,
         count(DISTINCT e.user_id) FILTER (WHERE f.feature = 'production_trip_started') AS starters,
         count(DISTINCT e.user_id) FILTER (WHERE f.feature = 'assignment_created') AS assigners
  FROM public.analytics_feature_days f
  JOIN eligible e ON e.user_id = f.user_id AND e.grant_id = f.grant_id AND e.active_on = f.active_on
  CROSS JOIN settings WHERE e.active_on BETWEEN starts AND ends
), signup_cohort AS MATERIALIZED (
  SELECT u.id AS user_id, c.grant_id, (u.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day
  FROM public.users u JOIN public.analytics_consents c ON c.user_id = u.id
  JOIN public.analytics_eligibility e ON e.user_id = u.id
  JOIN public.colleges college ON college.id = u.college_id AND college.status = 'active'
  CROSS JOIN settings
  WHERE u.role = 'student' AND u.status = 'active' AND u.student_enrollment_method IS NOT NULL
    AND u.id <> ALL($3::bigint[]) AND c.purpose_version = ${ACTIVITY_PURPOSE_VERSION}
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = u.id)
    AND c.granted_at >= GREATEST(u.created_at, e.attested_at) AND e.expires_at > statement_timestamp()
    AND (c.granted_at AT TIME ZONE 'Asia/Kolkata')::date = (u.created_at AT TIME ZONE 'Asia/Kolkata')::date
    AND (u.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN GREATEST(starts, cutoff) AND closed_through
), signup_returns AS (
  SELECT horizon.offset_days, count(s.user_id) AS eligible_accounts,
         count(s.user_id) FILTER (WHERE EXISTS (
           SELECT 1 FROM eligible a WHERE a.user_id = s.user_id AND a.grant_id = s.grant_id
             AND a.active_on = s.day + horizon.offset_days
         )) AS returned_accounts
  FROM (VALUES (1), (7), (30)) AS horizon(offset_days)
  CROSS JOIN settings LEFT JOIN signup_cohort s ON s.day + horizon.offset_days <= closed_through
  GROUP BY horizon.offset_days
), signup_activation AS (
  SELECT count(s.user_id) AS eligible_accounts,
         count(s.user_id) FILTER (WHERE EXISTS (
           SELECT 1 FROM eligible a WHERE a.user_id = s.user_id AND a.grant_id = s.grant_id
             AND a.active_on BETWEEN s.day AND s.day + 7
         )) AS activated_accounts
  FROM signup_cohort s CROSS JOIN settings WHERE s.day + 7 <= closed_through
), return_counts AS (
  SELECT horizon.offset_days,
         count(c.user_id) AS eligible_accounts,
         count(c.user_id) FILTER (WHERE EXISTS (
           SELECT 1 FROM eligible a
           WHERE a.user_id = c.user_id AND a.grant_id = c.grant_id AND a.active_on = c.day + horizon.offset_days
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
  'features', (SELECT jsonb_build_object(
    'studentRouteSavers', CASE WHEN first_recorded <= starts THEN savers END,
    'studentLiveRouteViewers', CASE WHEN first_recorded <= starts THEN viewers END,
    'driverTripStarters', CASE WHEN first_recorded <= starts THEN starters END,
    'collegeAdminAssignmentCreators', CASE WHEN first_recorded <= starts THEN assigners END
  ) FROM feature_counts),
  'acquisition', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('source', source, 'accounts', accounts) ORDER BY accounts DESC, source)
    FROM (
      SELECT a.source, count(*) AS accounts
      FROM public.analytics_campaign_attribution a
      JOIN public.analytics_consents c USING (user_id, grant_id)
      JOIN public.analytics_eligibility e USING (user_id)
      JOIN public.users u ON u.id = a.user_id AND u.status = 'active'
      JOIN public.colleges college ON college.id = u.college_id AND college.status = 'active'
      CROSS JOIN settings
      WHERE c.purpose_version = ${ACTIVITY_PURPOSE_VERSION} AND e.expires_at > statement_timestamp()
        AND c.granted_at >= e.attested_at
        AND a.user_id <> ALL($3::bigint[])
        AND a.first_seen_on BETWEEN GREATEST(starts, (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 29) AND ends
        AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = a.user_id AND p.revoked_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM public.analytics_exclusions x WHERE x.user_id = a.user_id)
      GROUP BY a.source
    ) sources
  ), '[]'::jsonb),
  'signupCohort', (SELECT jsonb_build_object(
    'activationEligible', eligible_accounts, 'activatedWithinSevenDays', activated_accounts,
    'returns', (SELECT jsonb_agg(jsonb_build_object(
      'day', offset_days, 'eligibleAccounts', eligible_accounts, 'returnedAccounts', returned_accounts
    ) ORDER BY offset_days) FROM signup_returns)
  ) FROM signup_activation),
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
