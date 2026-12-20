-- Isolated-review migration: route-scoped history invalidation and indexed
-- as-of boundary reads. Epoch changes are committed with their source edits.
CREATE TABLE public.eta_history_epochs (
  route_id bigint PRIMARY KEY REFERENCES public.routes(id) ON DELETE CASCADE,
  epoch uuid NOT NULL
);
REVOKE ALL ON public.eta_history_epochs FROM PUBLIC;

CREATE VIEW campus_tenant.eta_history_epochs WITH (security_barrier = true) AS
  SELECT e.route_id, e.epoch FROM public.eta_history_epochs e
   JOIN campus_tenant.routes r ON r.id = e.route_id;
REVOKE ALL ON campus_tenant.eta_history_epochs FROM PUBLIC;

CREATE INDEX trip_stop_arrival_route_time ON public.trip_stop_arrivals (route_id, arrived_at)
  WHERE segment_seconds > 0;
CREATE INDEX production_trip_route_ended_at ON public.trips (route_id, ended_at)
  WHERE source = 'production' AND status = 'ended' AND end_reason = 'completed' AND all_stops_confirmed;

CREATE FUNCTION campus_tenant.bump_eta_history_epochs(route_ids bigint[]) RETURNS void
LANGUAGE sql SET search_path = pg_catalog AS $$
  INSERT INTO public.eta_history_epochs AS e (route_id, epoch)
  SELECT r.id, gen_random_uuid() FROM public.routes r
   WHERE r.id = ANY (route_ids) ORDER BY r.id
  ON CONFLICT (route_id) DO UPDATE SET epoch = EXCLUDED.epoch;
$$;
REVOKE ALL ON FUNCTION campus_tenant.bump_eta_history_epochs(bigint[]) FROM PUBLIC;

CREATE FUNCTION campus_tenant.eta_history_route_changes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE affected bigint[];
BEGIN
  IF TG_TABLE_NAME = 'routes' THEN
    SELECT array_agg(id) INTO affected FROM eta_new;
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
        FROM (SELECT former AS route_id FROM changed UNION SELECT current FROM changed) routes;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_new;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT route_id) INTO affected FROM eta_old;
  ELSIF TG_TABLE_NAME = 'trips' THEN
    -- Normal GPS cursor changes do not invalidate a shared route epoch.
    WITH changed AS (
      SELECT o.route_id AS former, n.route_id AS current
      FROM eta_old o FULL JOIN eta_new n USING (id)
      WHERE ROW(o.route_id, o.source, o.status, o.end_reason, o.all_stops_confirmed, o.ended_at)
        IS DISTINCT FROM ROW(n.route_id, n.source, n.status, n.end_reason, n.all_stops_confirmed, n.ended_at)
    )
    SELECT array_agg(route_id) INTO affected
      FROM (SELECT former AS route_id FROM changed UNION SELECT current FROM changed) routes;
  ELSE
    SELECT array_agg(route_id) INTO affected
      FROM (SELECT route_id FROM eta_old UNION SELECT route_id FROM eta_new) routes;
  END IF;
  IF affected IS NOT NULL THEN PERFORM campus_tenant.bump_eta_history_epochs(affected); END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION campus_tenant.eta_history_route_changes() FROM PUBLIC;

CREATE FUNCTION campus_tenant.eta_history_incident_changes() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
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

-- Transition tables coalesce many removed arrival rows into one bump per route.
CREATE TRIGGER eta_history_insert AFTER INSERT ON public.trip_stop_arrivals
 REFERENCING NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_update AFTER UPDATE ON public.trip_stop_arrivals
 REFERENCING OLD TABLE AS eta_old NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_delete AFTER DELETE ON public.trip_stop_arrivals
 REFERENCING OLD TABLE AS eta_old FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_insert AFTER INSERT ON public.stops
 REFERENCING NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_update AFTER UPDATE ON public.stops
 REFERENCING OLD TABLE AS eta_old NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_delete AFTER DELETE ON public.stops
 REFERENCING OLD TABLE AS eta_old FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_insert AFTER INSERT ON public.trips
 REFERENCING NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_update AFTER UPDATE ON public.trips
 REFERENCING OLD TABLE AS eta_old NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_delete AFTER DELETE ON public.trips
 REFERENCING OLD TABLE AS eta_old FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();
CREATE TRIGGER eta_history_insert AFTER INSERT ON public.incidents
 REFERENCING NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_incident_changes();
CREATE TRIGGER eta_history_update AFTER UPDATE ON public.incidents
 REFERENCING OLD TABLE AS eta_old NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_incident_changes();
CREATE TRIGGER eta_history_delete AFTER DELETE ON public.incidents
 REFERENCING OLD TABLE AS eta_old FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_incident_changes();

CREATE TRIGGER eta_history_update AFTER UPDATE ON public.routes
 REFERENCING NEW TABLE AS eta_new FOR EACH STATEMENT EXECUTE FUNCTION campus_tenant.eta_history_route_changes();

-- The caller cannot select a different tenant through hint parameters. They
-- are accepted only after comparison to the actual current scoped live row.
-- The epoch and aggregate share the enclosing statement's MVCC snapshot.
CREATE FUNCTION campus_tenant.live_bus_projection_cached(
  target_bus bigint, hint_route bigint, hint_trip bigint, hint_stop integer,
  hint_epoch uuid, hint_from timestamptz, hint_until timestamptz
) RETURNS TABLE (
  payload campus_tenant.live_bus_projection_v1,
  history_epoch uuid, history_from text, history_until text, history_hit boolean
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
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
                       -- Limit candidate reads before checking parent trips. A bad
                       -- run reduces support instead of forcing a scan of old data.
                       -- Current-leg statistics use measured running time only;
                       -- later legs include boarding at the origin. All three
                       -- statistics must describe precisely the same population.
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
                               -- Match the eligibility boundary of the arrival view before
                               -- LIMIT, but retrieve the scoped prior trip only once.
                               JOIN LATERAL (
                                 -- Probe by primary key before applying the explicit tenant/route gate.
                                 -- The old plan retried a broad route scan for each evidence row.
                                 SELECT id, college_id, route_id, source, status, end_reason, all_stops_confirmed, ended_at
                                   FROM public.trips WHERE id = h.trip_id OFFSET 0
                               ) prior ON prior.college_id = campus_tenant.college_id()
                                 AND prior.route_id = h.route_id AND prior.source = 'production'
                              WHERE h.route_id = s.route_id AND h.stop_id = s.id
                                AND h.previous_stop_id = origin.id
                                AND h.arrived_at BETWEEN bl.recorded_at - interval '60 days' AND bl.recorded_at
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
             (SELECT min(a.arrived_at) + interval '60 days' FROM public.trip_stop_arrivals a
               WHERE a.route_id = r.id AND a.segment_seconds > 0
                 AND a.arrived_at BETWEEN bl.recorded_at - interval '60 days' AND bl.recorded_at),
             (SELECT min(a.arrived_at) FROM public.trip_stop_arrivals a
               WHERE a.route_id = r.id AND a.segment_seconds > 0 AND a.arrived_at > bl.recorded_at),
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
    WHERE b.id = target_bus
    ) q
$$;
REVOKE ALL ON FUNCTION campus_tenant.live_bus_projection_cached(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) FROM PUBLIC;
