-- Keep the high-frequency wire statement short and reuse the existing
-- tenant-scoped relations. No data is persisted, no backfill, and a rollback
-- to any prior application revision can leave this view installed.
CREATE VIEW campus_tenant.live_bus_projection_v1
WITH (security_barrier = true, security_invoker = true) AS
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
           (SELECT json_agg(json_build_array(s.lat, s.lng, s.position, CASE WHEN bl.source = 'production' AND origin.id IS NOT NULL THEN (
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
                               JOIN campus_tenant.trips prior ON prior.id = h.trip_id
                                 AND prior.route_id = h.route_id AND prior.source = 'production'
                              WHERE h.route_id = s.route_id AND h.stop_id = s.id
                                AND h.previous_stop_id = origin.id
                                AND h.arrived_at BETWEEN bl.recorded_at - interval '60 days' AND bl.recorded_at
                                AND h.segment_seconds > 0 AND h.trip_id <> bl.trip_id
                              ORDER BY h.arrived_at DESC LIMIT 12
                           ) evidence
                          WHERE evidence.duration > 0 AND evidence.status = 'ended'
                            AND evidence.end_reason = 'completed' AND evidence.all_stops_confirmed
                            AND evidence.ended_at <= bl.recorded_at
                            AND NOT EXISTS (SELECT 1 FROM campus_tenant.incidents i WHERE i.trip_id = evidence.trip_id)
                           HAVING count(*) >= 3
                         ) stats
                     ) END) ORDER BY s.position)
              FROM campus_tenant.stops s
              LEFT JOIN campus_tenant.stops origin ON origin.route_id = s.route_id AND origin.position = s.position - 1
             WHERE s.route_id = bl.route_id AND s.position >= bl.next_stop_index)
         END AS upcoming,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
           (SELECT json_agg(json_build_array(sample.lat, sample.lng, sample.speed, sample.accuracy, sample.time) ORDER BY sample.time DESC) FROM (
              SELECT lat, lng, speed_mps AS speed, accuracy_m AS accuracy, extract(epoch FROM recorded_at)*1000 AS time
              FROM campus_tenant.telemetry_samples WHERE trip_id = bl.trip_id ORDER BY seq DESC LIMIT 16
           ) sample WHERE sample.time >= extract(epoch FROM bl.recorded_at)*1000 - 15000)
         END AS recent,
         (SELECT count(*)::int FROM campus_tenant.stops s WHERE s.route_id = bl.route_id) AS stop_count
    FROM (SELECT * FROM campus_tenant.buses WHERE archived_at IS NULL) b
    JOIN campus_tenant.bus_live bl ON bl.bus_id = b.id
    LEFT JOIN campus_tenant.trips t ON t.id = bl.trip_id
    LEFT JOIN campus_tenant.routes r ON r.id = bl.route_id
    LEFT JOIN campus_tenant.stops ns ON ns.route_id = bl.route_id AND ns.position = bl.next_stop_index;
REVOKE ALL ON campus_tenant.live_bus_projection_v1 FROM PUBLIC;
