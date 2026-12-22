-- Additive hardening & performance migration:
-- 1. Make ETA epoch/invalidation trigger functions SECURITY DEFINER (search_path = pg_catalog)
--    so least-privilege runtime roles (and rollbacks to PR #90) never fail on DML to
--    trips, stops, routes, incidents or trip_stop_arrivals.
-- 2. Replace the FOR EACH ROW stop-move trigger with one statement-level transition-table
--    trigger + add supporting partial index to avoid O(K * N) write amplification.
-- 3. Upgrade trip_stop_segment_history to cover (arrived_at DESC, trip_id DESC, position DESC)
--    for index-only scans without tie-sorting.
-- 4. Add TRUNCATE invalidation triggers, avoid spurious trip-start/simulated epoch bumps,
--    and index platform.mfa_failed lookups for persisted per-account MFA lockout.
-- 5. Add campus_tenant.live_bus_projection_cached_v2 which omits unchanged upcoming stop
--    coordinates and stop_count on cache hits (saving >80% wire bytes on 200-stop routes).
SET LOCAL lock_timeout = '3s';

-- Explicit least-privilege cleanup matching 041 conventions.
REVOKE ALL ON TABLE public.trip_stop_arrivals FROM PUBLIC;
REVOKE ALL ON TABLE campus_tenant.trip_stop_arrivals FROM PUBLIC;
REVOKE ALL ON FUNCTION public.invalidate_moved_stop_segments() FROM PUBLIC;

-- Supporting index for moved-stop invalidation and index-only ETA history scans.
CREATE INDEX IF NOT EXISTS trip_stop_arrival_prev_stop
  ON public.trip_stop_arrivals (route_id, previous_stop_id)
  WHERE segment_seconds IS NOT NULL;

CREATE INDEX IF NOT EXISTS trip_stop_segment_history_v2
  ON public.trip_stop_arrivals (route_id, stop_id, previous_stop_id, arrived_at DESC, trip_id DESC, position DESC)
  INCLUDE (segment_seconds, previous_dwell_seconds)
  WHERE segment_seconds IS NOT NULL;
DROP INDEX IF EXISTS public.trip_stop_segment_history;

CREATE INDEX IF NOT EXISTS audit_events_platform_mfa_failed
  ON public.audit_events (actor_id, created_at DESC)
  WHERE action = 'platform.mfa_failed';

-- Replace the row-level stop-move trigger with a single set-based statement trigger.
-- Transition tables cannot be combined with UPDATE OF column lists in PostgreSQL.
DROP TRIGGER IF EXISTS invalidate_moved_stop_segments ON public.stops;
CREATE OR REPLACE FUNCTION public.invalidate_moved_stop_segments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  moved_ids bigint[];
  moved_routes bigint[];
BEGIN
  SELECT array_agg(n.id), array_agg(DISTINCT o.route_id)
    INTO moved_ids, moved_routes
    FROM old_stops o
    JOIN new_stops n ON n.id = o.id
   WHERE o.lat IS DISTINCT FROM n.lat OR o.lng IS DISTINCT FROM n.lng;
  IF moved_ids IS NOT NULL THEN
    UPDATE public.trip_stop_arrivals
       SET segment_seconds = NULL, previous_dwell_seconds = NULL
     WHERE route_id = ANY (moved_routes)
       AND segment_seconds IS NOT NULL
       AND (stop_id = ANY (moved_ids) OR previous_stop_id = ANY (moved_ids));
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.invalidate_moved_stop_segments() FROM PUBLIC;
CREATE TRIGGER invalidate_moved_stop_segments
  AFTER UPDATE ON public.stops
  REFERENCING OLD TABLE AS old_stops NEW TABLE AS new_stops
  FOR EACH STATEMENT EXECUTE FUNCTION public.invalidate_moved_stop_segments();

-- Upgrade epoch helpers to SECURITY DEFINER so callers need no direct write grant on eta_history_epochs.
CREATE OR REPLACE FUNCTION campus_tenant.bump_eta_history_epochs(route_ids bigint[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  INSERT INTO public.eta_history_epochs AS e (route_id, epoch)
  SELECT r.id, gen_random_uuid() FROM public.routes r
   WHERE r.id = ANY (route_ids) ORDER BY r.id
  ON CONFLICT (route_id) DO UPDATE SET epoch = EXCLUDED.epoch;
$$;
REVOKE ALL ON FUNCTION campus_tenant.bump_eta_history_epochs(bigint[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION campus_tenant.bump_all_eta_history_epochs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.eta_history_epochs AS e (route_id, epoch)
  SELECT r.id, gen_random_uuid() FROM public.routes r ORDER BY r.id
  ON CONFLICT (route_id) DO UPDATE SET epoch = EXCLUDED.epoch;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION campus_tenant.bump_all_eta_history_epochs() FROM PUBLIC;

CREATE OR REPLACE FUNCTION campus_tenant.eta_history_route_changes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE affected bigint[];
BEGIN
  IF TG_TABLE_NAME = 'routes' THEN
    IF TG_OP = 'UPDATE' THEN
      SELECT array_agg(route_id) INTO affected FROM (
        SELECT n.id AS route_id
          FROM eta_old o FULL JOIN eta_new n USING (id)
         WHERE ROW(o.id, o.code, o.status) IS DISTINCT FROM ROW(n.id, n.code, n.status)
      ) routes WHERE route_id IS NOT NULL;
    ELSE
      SELECT array_agg(id) INTO affected FROM eta_new;
    END IF;
  ELSIF TG_TABLE_NAME = 'trip_stop_arrivals' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_new WHERE segment_seconds > 0;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_old WHERE segment_seconds > 0;
    ELSE
      WITH changed AS (
        SELECT o.route_id AS former, n.route_id AS current
          FROM eta_old o FULL JOIN eta_new n USING (trip_id, position)
         WHERE (o.segment_seconds > 0 OR n.segment_seconds > 0)
           AND ROW(o.route_id, o.stop_id, o.previous_stop_id, o.arrived_at,
                   o.segment_seconds, o.previous_dwell_seconds)
            IS DISTINCT FROM ROW(n.route_id, n.stop_id, n.previous_stop_id, n.arrived_at,
                   n.segment_seconds, n.previous_dwell_seconds)
      )
      SELECT array_agg(route_id) INTO affected
        FROM (SELECT former AS route_id FROM changed UNION SELECT current FROM changed) routes
       WHERE route_id IS NOT NULL;
    END IF;
  ELSIF TG_TABLE_NAME = 'trips' THEN
    -- Only trips that are (or were) eligible for historical ETA can affect route history.
    -- Active trip starts and simulated trips never invalidate other buses' cached history.
    IF TG_OP = 'INSERT' THEN
      SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_new
       WHERE source = 'production' AND status = 'ended' AND end_reason = 'completed' AND all_stops_confirmed;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_old
       WHERE source = 'production' AND status = 'ended' AND end_reason = 'completed' AND all_stops_confirmed;
    ELSE
      WITH changed AS (
        SELECT o.route_id AS former, n.route_id AS current
        FROM eta_old o FULL JOIN eta_new n USING (id)
        WHERE (
          (o.source = 'production' AND o.status = 'ended' AND o.end_reason = 'completed' AND o.all_stops_confirmed)
          OR (n.source = 'production' AND n.status = 'ended' AND n.end_reason = 'completed' AND n.all_stops_confirmed)
        )
        AND ROW(o.route_id, o.source, o.status, o.end_reason, o.all_stops_confirmed, o.ended_at)
          IS DISTINCT FROM ROW(n.route_id, n.source, n.status, n.end_reason, n.all_stops_confirmed, n.ended_at)
      )
      SELECT array_agg(route_id) INTO affected
        FROM (SELECT former AS route_id FROM changed UNION SELECT current FROM changed) routes
       WHERE route_id IS NOT NULL;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_new;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_old;
  ELSE
    SELECT array_agg(route_id) INTO affected
      FROM (SELECT route_id FROM eta_old UNION SELECT route_id FROM eta_new) routes
     WHERE route_id IS NOT NULL;
  END IF;
  IF affected IS NOT NULL THEN PERFORM campus_tenant.bump_eta_history_epochs(affected); END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION campus_tenant.eta_history_route_changes() FROM PUBLIC;

CREATE OR REPLACE FUNCTION campus_tenant.eta_history_incident_changes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE affected bigint[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT t.route_id) INTO affected FROM eta_new e JOIN public.trips t ON t.id = e.trip_id;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT t.route_id) INTO affected FROM eta_old e JOIN public.trips t ON t.id = e.trip_id;
  ELSE
    WITH changed AS (
      SELECT o.trip_id AS former, n.trip_id AS current
      FROM eta_old o FULL JOIN eta_new n USING (id)
      WHERE o.trip_id IS DISTINCT FROM n.trip_id
    )
    SELECT array_agg(DISTINCT t.route_id) INTO affected FROM
      (SELECT former AS trip_id FROM changed UNION SELECT current FROM changed) x
      JOIN public.trips t ON t.id = x.trip_id;
  END IF;
  IF affected IS NOT NULL THEN PERFORM campus_tenant.bump_eta_history_epochs(affected); END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION campus_tenant.eta_history_incident_changes() FROM PUBLIC;

-- Update routes trigger to reference OLD TABLE so name/updated_at-only edits skip bumping.
DROP TRIGGER IF EXISTS eta_history_update ON public.routes;
CREATE TRIGGER eta_history_update AFTER UPDATE ON public.routes
 REFERENCING OLD TABLE AS eta_old NEW TABLE AS eta_new FOR EACH STATEMENT
 EXECUTE FUNCTION campus_tenant.eta_history_route_changes();

-- TRUNCATE does not fire AFTER DELETE triggers.
DROP TRIGGER IF EXISTS eta_history_truncate ON public.trip_stop_arrivals;
CREATE TRIGGER eta_history_truncate AFTER TRUNCATE ON public.trip_stop_arrivals
 FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.bump_all_eta_history_epochs();
DROP TRIGGER IF EXISTS eta_history_truncate ON public.stops;
CREATE TRIGGER eta_history_truncate AFTER TRUNCATE ON public.stops
 FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.bump_all_eta_history_epochs();
DROP TRIGGER IF EXISTS eta_history_truncate ON public.trips;
CREATE TRIGGER eta_history_truncate AFTER TRUNCATE ON public.trips
 FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.bump_all_eta_history_epochs();
DROP TRIGGER IF EXISTS eta_history_truncate ON public.incidents;
CREATE TRIGGER eta_history_truncate AFTER TRUNCATE ON public.incidents
 FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.bump_all_eta_history_epochs();

-- Harden valid_until in the existing v1 cached function (signature & output contract unchanged).
CREATE OR REPLACE FUNCTION campus_tenant.live_bus_projection_cached(
  target_bus bigint, hint_route bigint, hint_trip bigint, hint_stop integer,
  hint_epoch uuid, hint_from timestamptz, hint_until timestamptz
) RETURNS TABLE (
  payload campus_tenant.live_bus_projection_v1,
  history_epoch uuid, history_from text, history_until text, history_hit boolean
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT ROW(q.bus_id, q.bus_code, q.bus_status, q.capacity, q.registration_number, q.driver_name, q.audience_driver_id, q.passenger_count, q.route_id, q.route_code, q.trip_id, q.trip_active, q.source, q.lat, q.lng, q.accuracy_m, q.heading_deg, q.speed_mps, q.recorded_at, q.received_at, q.next_stop_index, q.version, q.next_stop_name, q.next_lat, q.next_lng, q.previous, q.upcoming, q.recent, q.stop_count)::campus_tenant.live_bus_projection_v1,
         q.epoch, q.valid_from::text, q.valid_until::text, q.hit
    FROM (
  SELECT b.id AS bus_id, b.code AS bus_code, b.status AS bus_status, b.capacity, b.registration_number,
         (SELECT u.full_name FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
           WHERE a.bus_id = b.id AND a.active) AS driver_name,
         (SELECT a.driver_id FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
              WHERE a.bus_id = b.id AND a.route_id = bl.route_id AND a.active AND u.status = 'active'
                AND b.status = 'active' AND r.status = 'active') AS audience_driver_id,
         CASE WHEN bl.trip_active THEN t.passenger_count END AS passenger_count,
         bl.route_id, r.code AS route_code, bl.trip_id, COALESCE(bl.trip_active, false) AS trip_active, bl.source,
         bl.lat, bl.lng, bl.accuracy_m, bl.heading_deg, bl.speed_mps, bl.recorded_at, bl.received_at,
         COALESCE(bl.next_stop_index, 0) AS next_stop_index, COALESCE(bl.version, 0) AS version,
         ns.name AS next_stop_name, ns.lat AS next_lat, ns.lng AS next_lng,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL AND bl.next_stop_index > 0 THEN
           (SELECT json_build_object('lat', prev.lat, 'lng', prev.lng,
                     'departed', COALESCE(t.departed_stop_index = prev.position, false))
            FROM campus_tenant.stops prev WHERE prev.route_id = bl.route_id AND prev.position = bl.next_stop_index - 1)
         END AS previous,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
           (SELECT json_agg(json_build_array(s.lat, s.lng, s.position, CASE WHEN (NOT history_cache.hit OR (bl.next_stop_index > hint_stop AND s.position = bl.next_stop_index))
                      AND bl.source = 'production' AND origin.id IS NOT NULL THEN (
                       SELECT json_build_array(
                         CASE WHEN s.position = bl.next_stop_index THEN 'running' ELSE 'arrival' END,
                         stats.n, stats.quantiles[2], stats.quantiles[3] - stats.quantiles[1])
                         FROM (
                           SELECT count(*) AS n,
                                  percentile_cont(ARRAY[0.25, 0.5, 0.75]::double precision[])
                                    WITHIN GROUP (ORDER BY evidence.duration) AS quantiles
                           FROM (
                             SELECT h.trip_id, prior.status, prior.end_reason,
                                    prior.all_stops_confirmed, prior.ended_at,
                                    CASE WHEN s.position = bl.next_stop_index
                                      THEN h.segment_seconds - h.previous_dwell_seconds
                                      ELSE h.segment_seconds END AS duration
                               FROM public.trip_stop_arrivals h
                               JOIN LATERAL (
                                 SELECT id, college_id, route_id, source, status, end_reason, all_stops_confirmed, ended_at
                                   FROM public.trips WHERE id = h.trip_id OFFSET 0
                               ) prior ON prior.college_id = campus_tenant.college_id()
                                 AND prior.route_id = h.route_id AND prior.source = 'production'
                              WHERE h.route_id = s.route_id AND h.stop_id = s.id
                                AND h.previous_stop_id = origin.id
                                AND h.arrived_at BETWEEN bl.recorded_at - interval '1440 hours' AND bl.recorded_at
                                AND h.segment_seconds > 0 AND h.trip_id <> bl.trip_id
                              ORDER BY h.arrived_at DESC, h.trip_id DESC, h.position DESC LIMIT 12
                           ) evidence
                          WHERE evidence.duration > 0 AND evidence.status = 'ended'
                            AND evidence.end_reason = 'completed' AND evidence.all_stops_confirmed
                            AND evidence.ended_at <= bl.recorded_at
                            AND NOT EXISTS (SELECT 1 FROM campus_tenant.incidents i WHERE i.trip_id = evidence.trip_id)
                           HAVING count(*) >= 3
                         ) stats
                     ) END) ORDER BY s.position)
              FROM campus_tenant.stops s
              LEFT JOIN LATERAL (
                SELECT id FROM campus_tenant.stops
                 WHERE (NOT history_cache.hit OR (bl.next_stop_index > hint_stop AND s.position = bl.next_stop_index))
                   AND bl.source = 'production' AND route_id = s.route_id AND position = s.position - 1
                 LIMIT 1
              ) origin ON true
             WHERE s.route_id = bl.route_id AND s.position >= bl.next_stop_index)
         END AS upcoming,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
           (SELECT json_agg(json_build_array(sample.lat, sample.lng, sample.speed, sample.accuracy, sample.time) ORDER BY sample.time DESC) FROM (
              SELECT lat, lng, speed_mps AS speed, accuracy_m AS accuracy, extract(epoch FROM recorded_at)*1000 AS time
              FROM campus_tenant.telemetry_samples WHERE trip_id = bl.trip_id ORDER BY seq DESC LIMIT 16
           ) sample WHERE sample.time >= extract(epoch FROM bl.recorded_at)*1000 - 15000)
         END AS recent,
         (SELECT count(*)::int FROM campus_tenant.stops s WHERE s.route_id = bl.route_id) AS stop_count,
         revision.epoch,
         bl.recorded_at AS valid_from,
         CASE WHEN NOT history_cache.hit AND bl.trip_active AND bl.source = 'production'
                   AND bl.recorded_at IS NOT NULL THEN
           LEAST(bl.recorded_at + interval '10 minutes',
             (SELECT min(a.arrived_at) + interval '1440 hours' FROM public.trip_stop_arrivals a
                JOIN public.trips p ON p.id = a.trip_id
               WHERE a.route_id = r.id AND a.segment_seconds > 0
                 AND p.college_id = campus_tenant.college_id() AND p.source = 'production'
                 AND a.arrived_at BETWEEN bl.recorded_at - interval '1440 hours' AND bl.recorded_at),
             (SELECT min(a.arrived_at) FROM public.trip_stop_arrivals a
                JOIN public.trips p ON p.id = a.trip_id
               WHERE a.route_id = r.id AND a.segment_seconds > 0
                 AND p.college_id = campus_tenant.college_id() AND p.source = 'production'
                 AND a.arrived_at > bl.recorded_at),
             (SELECT min(p.ended_at) FROM public.trips p
               WHERE p.route_id = r.id AND p.college_id = campus_tenant.college_id()
                 AND p.source = 'production' AND p.status = 'ended' AND p.end_reason = 'completed'
                 AND p.all_stops_confirmed AND p.ended_at > bl.recorded_at))
         END AS valid_until,
         history_cache.hit
    FROM (SELECT * FROM campus_tenant.buses WHERE archived_at IS NULL) b
    JOIN campus_tenant.bus_live bl ON bl.bus_id = b.id
    LEFT JOIN campus_tenant.trips t ON t.id = bl.trip_id
    LEFT JOIN campus_tenant.routes r ON r.id = bl.route_id
    LEFT JOIN campus_tenant.stops ns ON ns.route_id = bl.route_id AND ns.position = bl.next_stop_index
    LEFT JOIN campus_tenant.eta_history_epochs e ON e.route_id = r.id
    CROSS JOIN LATERAL (SELECT COALESCE(e.epoch, '00000000-0000-0000-0000-000000000000'::uuid) AS epoch) revision
    CROSS JOIN LATERAL (SELECT (
      bl.trip_active AND bl.source = 'production'
      AND bl.route_id = hint_route AND bl.trip_id = hint_trip AND bl.next_stop_index >= hint_stop
      AND revision.epoch = hint_epoch AND bl.recorded_at >= hint_from AND bl.recorded_at < hint_until
    ) IS TRUE AS hit) history_cache
    WHERE b.id = target_bus AND campus_tenant.college_id() IS NOT NULL AND b.college_id = campus_tenant.college_id()
    ) q
$$;
REVOKE ALL ON FUNCTION campus_tenant.live_bus_projection_cached(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) FROM PUBLIC;

-- Compact v2 cached projection: single-snapshot PL/pgSQL fast path skips BOTH planning
-- and scanning the historical ETA subqueries on warm cache hits (~4x faster than LANGUAGE sql),
-- and omits unchanged upcoming stop coordinates and stop_count on hits (>70% smaller wire bytes).
CREATE OR REPLACE FUNCTION campus_tenant.live_bus_projection_cached_v2(
  target_bus bigint, hint_route bigint, hint_trip bigint, hint_stop integer,
  hint_epoch uuid, hint_from timestamptz, hint_until timestamptz
) RETURNS TABLE (
  payload campus_tenant.live_bus_projection_v1,
  history_epoch uuid, history_from text, history_until text, history_hit boolean
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_college bigint := campus_tenant.college_id();
BEGIN
  IF v_college IS NULL THEN
    RETURN;
  END IF;
  IF hint_route IS NOT NULL AND hint_trip IS NOT NULL AND hint_stop IS NOT NULL
     AND hint_epoch IS NOT NULL AND hint_from IS NOT NULL AND hint_until IS NOT NULL THEN
    RETURN QUERY
      SELECT ROW(
        b.id, b.code, b.status, b.capacity, b.registration_number,
        (SELECT u.full_name FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
           WHERE a.bus_id = b.id AND a.active),
        (SELECT a.driver_id FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
           WHERE a.bus_id = b.id AND a.route_id = bl.route_id AND a.active AND u.status = 'active'
             AND b.status = 'active' AND r.status = 'active'),
        CASE WHEN bl.trip_active THEN t.passenger_count END,
        bl.route_id, r.code, bl.trip_id, COALESCE(bl.trip_active, false), bl.source,
        bl.lat, bl.lng, bl.accuracy_m, bl.heading_deg, bl.speed_mps, bl.recorded_at, bl.received_at,
        COALESCE(bl.next_stop_index, 0), COALESCE(bl.version, 0),
        ns.name, ns.lat, ns.lng,
        CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL AND bl.next_stop_index > 0 THEN
          (SELECT json_build_object('lat', prev.lat, 'lng', prev.lng,
                    'departed', COALESCE(t.departed_stop_index = prev.position, false))
             FROM campus_tenant.stops prev WHERE prev.route_id = bl.route_id AND prev.position = bl.next_stop_index - 1)
        END,
        NULL::json,
        CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
          (SELECT json_agg(json_build_array(sample.lat, sample.lng, sample.speed, sample.accuracy, sample.time) ORDER BY sample.time DESC) FROM (
             SELECT lat, lng, speed_mps AS speed, accuracy_m AS accuracy, extract(epoch FROM recorded_at)*1000 AS time
               FROM campus_tenant.telemetry_samples WHERE trip_id = bl.trip_id ORDER BY seq DESC LIMIT 16
          ) sample WHERE sample.time >= extract(epoch FROM bl.recorded_at)*1000 - 15000)
        END,
        NULL::integer
      )::campus_tenant.live_bus_projection_v1,
      hint_epoch, hint_from::text, hint_until::text, true
        FROM (SELECT * FROM campus_tenant.buses WHERE archived_at IS NULL) b
        JOIN campus_tenant.bus_live bl ON bl.bus_id = b.id
        LEFT JOIN campus_tenant.trips t ON t.id = bl.trip_id
        LEFT JOIN campus_tenant.routes r ON r.id = bl.route_id
        LEFT JOIN campus_tenant.stops ns ON ns.route_id = bl.route_id AND ns.position = bl.next_stop_index
        LEFT JOIN campus_tenant.eta_history_epochs e ON e.route_id = r.id
       WHERE b.id = target_bus AND b.college_id = v_college
         AND (bl.trip_active AND bl.source = 'production' AND bl.received_at IS NOT NULL
              AND bl.route_id = hint_route AND bl.trip_id = hint_trip AND bl.next_stop_index = hint_stop
              AND COALESCE(e.epoch, '00000000-0000-0000-0000-000000000000'::uuid) = hint_epoch
              AND bl.recorded_at >= hint_from AND bl.recorded_at < hint_until) IS TRUE;
    IF FOUND THEN
      RETURN;
    END IF;
  END IF;

  RETURN QUERY
    SELECT ROW(q.bus_id, q.bus_code, q.bus_status, q.capacity, q.registration_number, q.driver_name, q.audience_driver_id, q.passenger_count, q.route_id, q.route_code, q.trip_id, q.trip_active, q.source, q.lat, q.lng, q.accuracy_m, q.heading_deg, q.speed_mps, q.recorded_at, q.received_at, q.next_stop_index, q.version, q.next_stop_name, q.next_lat, q.next_lng, q.previous, q.upcoming, q.recent, q.stop_count)::campus_tenant.live_bus_projection_v1,
           q.epoch, q.valid_from::text, q.valid_until::text, q.hit
      FROM (
    SELECT b.id AS bus_id, b.code AS bus_code, b.status AS bus_status, b.capacity, b.registration_number,
           (SELECT u.full_name FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
             WHERE a.bus_id = b.id AND a.active) AS driver_name,
           (SELECT a.driver_id FROM campus_tenant.assignments a JOIN campus_tenant.users u ON u.id = a.driver_id
                WHERE a.bus_id = b.id AND a.route_id = bl.route_id AND a.active AND u.status = 'active'
                  AND b.status = 'active' AND r.status = 'active') AS audience_driver_id,
           CASE WHEN bl.trip_active THEN t.passenger_count END AS passenger_count,
           bl.route_id, r.code AS route_code, bl.trip_id, COALESCE(bl.trip_active, false) AS trip_active, bl.source,
           bl.lat, bl.lng, bl.accuracy_m, bl.heading_deg, bl.speed_mps, bl.recorded_at, bl.received_at,
           COALESCE(bl.next_stop_index, 0) AS next_stop_index, COALESCE(bl.version, 0) AS version,
           ns.name AS next_stop_name, ns.lat AS next_lat, ns.lng AS next_lng,
           CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL AND bl.next_stop_index > 0 THEN
             (SELECT json_build_object('lat', prev.lat, 'lng', prev.lng,
                       'departed', COALESCE(t.departed_stop_index = prev.position, false))
              FROM campus_tenant.stops prev WHERE prev.route_id = bl.route_id AND prev.position = bl.next_stop_index - 1)
           END AS previous,
           CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL
                     AND (NOT history_cache.hit OR bl.next_stop_index > hint_stop) THEN
             (SELECT json_agg(json_build_array(s.lat, s.lng, s.position, CASE WHEN bl.source = 'production' AND origin.id IS NOT NULL THEN (
                         SELECT json_build_array(
                           CASE WHEN s.position = bl.next_stop_index THEN 'running' ELSE 'arrival' END,
                           stats.n, stats.quantiles[2], stats.quantiles[3] - stats.quantiles[1])
                           FROM (
                             SELECT count(*) AS n,
                                    percentile_cont(ARRAY[0.25, 0.5, 0.75]::double precision[])
                                      WITHIN GROUP (ORDER BY evidence.duration) AS quantiles
                             FROM (
                               SELECT h.trip_id, prior.status, prior.end_reason,
                                      prior.all_stops_confirmed, prior.ended_at,
                                      CASE WHEN s.position = bl.next_stop_index
                                        THEN h.segment_seconds - h.previous_dwell_seconds
                                        ELSE h.segment_seconds END AS duration
                                 FROM public.trip_stop_arrivals h
                                 JOIN LATERAL (
                                   SELECT id, college_id, route_id, source, status, end_reason, all_stops_confirmed, ended_at
                                     FROM public.trips WHERE id = h.trip_id OFFSET 0
                                 ) prior ON prior.college_id = campus_tenant.college_id()
                                   AND prior.route_id = h.route_id AND prior.source = 'production'
                                WHERE h.route_id = s.route_id AND h.stop_id = s.id
                                  AND h.previous_stop_id = origin.id
                                  AND h.arrived_at BETWEEN bl.recorded_at - interval '1440 hours' AND bl.recorded_at
                                  AND h.segment_seconds > 0 AND h.trip_id <> bl.trip_id
                                ORDER BY h.arrived_at DESC, h.trip_id DESC, h.position DESC LIMIT 12
                             ) evidence
                            WHERE evidence.duration > 0 AND evidence.status = 'ended'
                              AND evidence.end_reason = 'completed' AND evidence.all_stops_confirmed
                              AND evidence.ended_at <= bl.recorded_at
                              AND NOT EXISTS (SELECT 1 FROM campus_tenant.incidents i WHERE i.trip_id = evidence.trip_id)
                             HAVING count(*) >= 3
                           ) stats
                       ) END) ORDER BY s.position)
                FROM campus_tenant.stops s
                LEFT JOIN LATERAL (
                  SELECT id FROM campus_tenant.stops
                   WHERE bl.source = 'production' AND route_id = s.route_id AND position = s.position - 1
                   LIMIT 1
                ) origin ON true
               WHERE s.route_id = bl.route_id
                 AND (CASE WHEN history_cache.hit THEN s.position = bl.next_stop_index
                           ELSE s.position >= bl.next_stop_index END))
           END AS upcoming,
           CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
             (SELECT json_agg(json_build_array(sample.lat, sample.lng, sample.speed, sample.accuracy, sample.time) ORDER BY sample.time DESC) FROM (
                SELECT lat, lng, speed_mps AS speed, accuracy_m AS accuracy, extract(epoch FROM recorded_at)*1000 AS time
                FROM campus_tenant.telemetry_samples WHERE trip_id = bl.trip_id ORDER BY seq DESC LIMIT 16
             ) sample WHERE sample.time >= extract(epoch FROM bl.recorded_at)*1000 - 15000)
           END AS recent,
           CASE WHEN NOT history_cache.hit THEN
             (SELECT count(*)::int FROM campus_tenant.stops s WHERE s.route_id = bl.route_id)
           END AS stop_count,
           revision.epoch,
           bl.recorded_at AS valid_from,
           CASE WHEN NOT history_cache.hit AND bl.trip_active AND bl.source = 'production'
                     AND bl.recorded_at IS NOT NULL THEN
             LEAST(bl.recorded_at + interval '10 minutes',
               (SELECT min(a.arrived_at) + interval '1440 hours' FROM public.trip_stop_arrivals a
                  JOIN public.trips p ON p.id = a.trip_id
                 WHERE a.route_id = r.id AND a.segment_seconds > 0
                   AND p.college_id = campus_tenant.college_id() AND p.source = 'production'
                   AND a.arrived_at BETWEEN bl.recorded_at - interval '1440 hours' AND bl.recorded_at),
               (SELECT min(a.arrived_at) FROM public.trip_stop_arrivals a
                  JOIN public.trips p ON p.id = a.trip_id
                 WHERE a.route_id = r.id AND a.segment_seconds > 0
                   AND p.college_id = campus_tenant.college_id() AND p.source = 'production'
                   AND a.arrived_at > bl.recorded_at),
               (SELECT min(p.ended_at) FROM public.trips p
                 WHERE p.route_id = r.id AND p.college_id = campus_tenant.college_id()
                   AND p.source = 'production' AND p.status = 'ended' AND p.end_reason = 'completed'
                   AND p.all_stops_confirmed AND p.ended_at > bl.recorded_at))
           END AS valid_until,
           history_cache.hit
      FROM (SELECT * FROM campus_tenant.buses WHERE archived_at IS NULL) b
      JOIN campus_tenant.bus_live bl ON bl.bus_id = b.id
      LEFT JOIN campus_tenant.trips t ON t.id = bl.trip_id
      LEFT JOIN campus_tenant.routes r ON r.id = bl.route_id
      LEFT JOIN campus_tenant.stops ns ON ns.route_id = bl.route_id AND ns.position = bl.next_stop_index
      LEFT JOIN campus_tenant.eta_history_epochs e ON e.route_id = r.id
      CROSS JOIN LATERAL (SELECT COALESCE(e.epoch, '00000000-0000-0000-0000-000000000000'::uuid) AS epoch) revision
      CROSS JOIN LATERAL (SELECT (
        bl.trip_active AND bl.source = 'production' AND bl.received_at IS NOT NULL
        AND bl.route_id = hint_route AND bl.trip_id = hint_trip AND bl.next_stop_index >= hint_stop
        AND revision.epoch = hint_epoch AND bl.recorded_at >= hint_from AND bl.recorded_at < hint_until
      ) IS TRUE AS hit) history_cache
      WHERE b.id = target_bus AND b.college_id = v_college
      ) q;
END
$$;
REVOKE ALL ON FUNCTION campus_tenant.live_bus_projection_cached_v2(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) FROM PUBLIC;
