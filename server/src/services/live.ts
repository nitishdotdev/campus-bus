import { MOTION_WINDOW_MS, projectArrivals, type PredictionInputs } from './arrivals.js';
import { DEFAULT_THRESHOLDS, TELEMETRY_LIMITS, type BusLive, type BusPosition, type FreshnessThresholds } from '@campusbus/shared';
import { collegeDbScope, type Db, type Queryable } from '../db.js';
import { recordAssignedRecipient } from './liveAudience.js';

// Pack only the internal PostgreSQL representation. The public ETA contract
// still uses the existing named fields and numeric values.
type History = NonNullable<NonNullable<PredictionInputs['upcoming']>[number]['history']>;
type PackedHistory = [History['basis'], number, number, number];
type PackedStop = [number, number, number, PackedHistory | null];
type PackedSample = [number, number, number | null, number, number];
type WireLiveRow = Omit<LiveRow, 'upcoming' | 'recent'> & {
  upcoming: PackedStop[] | null;
  recent: PackedSample[] | null;
};


/** Row shape of the live-bus query. Timestamps arrive as Date objects from pg. */
export interface LiveRow extends PredictionInputs {
  bus_id: number;
  bus_code: string;
  bus_status: 'active' | 'disabled';
  capacity: number;
  registration_number: string | null;
  passenger_count: number | null;
  driver_name: string | null;
  route_id: number | null;
  route_code: string | null;
  trip_id: number | null;
  trip_active: boolean;
  source: 'production' | 'simulated' | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  heading_deg: number | null;
  speed_mps: number | null;
  recorded_at: Date | null;
  received_at: Date | null;
  next_stop_index: number;
  next_stop_name: string | null;
  next_lat: number | null;
  next_lng: number | null;
  stop_count: number;
  version: number;
}

const liveSelect = (platform: boolean, includeAudience = false) => `
  SELECT b.id AS bus_id, b.code AS bus_code, b.status AS bus_status, b.capacity, b.registration_number,
         (SELECT u.full_name FROM assignments a JOIN users u ON u.id = a.driver_id
           WHERE a.bus_id = b.id AND a.active) AS driver_name,
         ${includeAudience ? `(SELECT a.driver_id FROM assignments a JOIN users u ON u.id = a.driver_id
              WHERE a.bus_id = b.id AND a.route_id = bl.route_id AND a.active AND u.status = 'active'
                AND b.status = 'active' AND r.status = 'active') AS audience_driver_id,` : ''}
         CASE WHEN bl.trip_active THEN t.passenger_count END AS passenger_count,
         bl.route_id, r.code AS route_code, bl.trip_id, COALESCE(bl.trip_active, false) AS trip_active, bl.source,
         bl.lat, bl.lng, bl.accuracy_m, bl.heading_deg, bl.speed_mps, bl.recorded_at, bl.received_at,
         COALESCE(bl.next_stop_index, 0) AS next_stop_index, COALESCE(bl.version, 0) AS version,
         ns.name AS next_stop_name, ns.lat AS next_lat, ns.lng AS next_lng,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL AND bl.next_stop_index > 0 THEN
           (SELECT json_build_object('lat', prev.lat, 'lng', prev.lng,
                     'departed', COALESCE(t.departed_stop_index = prev.position, false))
            FROM stops prev WHERE prev.route_id = bl.route_id AND prev.position = bl.next_stop_index - 1)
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
                             FROM trip_stop_arrivals h
                             JOIN LATERAL (
                               SELECT id, college_id, route_id, source, status, end_reason, all_stops_confirmed, ended_at
                                 FROM trips WHERE id = h.trip_id OFFSET 0
                             ) prior ON prior.college_id = ${platform ? 'r.college_id' : 'campus_tenant.college_id()'}
                               AND prior.route_id = h.route_id AND prior.source = 'production'
                            WHERE h.route_id = s.route_id AND h.stop_id = s.id AND h.previous_stop_id = origin.id
                              AND h.arrived_at BETWEEN bl.recorded_at - interval '1440 hours' AND bl.recorded_at
                              AND h.segment_seconds > 0 AND h.trip_id <> bl.trip_id
                            ORDER BY h.arrived_at DESC, h.trip_id DESC, h.position DESC LIMIT 12
                         ) evidence
                        WHERE evidence.duration > 0
                          AND evidence.status = 'ended' AND evidence.end_reason = 'completed' AND evidence.all_stops_confirmed
                          AND evidence.ended_at <= bl.recorded_at
                          AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.trip_id = evidence.trip_id)
                           HAVING count(*) >= 3
                         ) stats
                     ) END) ORDER BY s.position)
              FROM stops s
              LEFT JOIN stops origin ON origin.route_id = s.route_id AND origin.position = s.position - 1
             WHERE s.route_id = bl.route_id AND s.position >= bl.next_stop_index)
         END AS upcoming,
         CASE WHEN bl.trip_active AND bl.received_at IS NOT NULL THEN
           (SELECT json_agg(json_build_array(sample.lat, sample.lng, sample.speed, sample.accuracy, sample.time) ORDER BY sample.time DESC) FROM (
              SELECT lat, lng, speed_mps AS speed, accuracy_m AS accuracy, extract(epoch FROM recorded_at)*1000 AS time
              FROM telemetry_samples WHERE trip_id = bl.trip_id ORDER BY seq DESC LIMIT 16
           ) sample WHERE sample.time >= extract(epoch FROM bl.recorded_at)*1000 - ${MOTION_WINDOW_MS})
         END AS recent,
         (SELECT count(*)::int FROM stops s WHERE s.route_id = bl.route_id) AS stop_count
    FROM (SELECT * FROM buses WHERE archived_at IS NULL) b
    ${platform ? 'LEFT JOIN' : 'JOIN'} bus_live bl ON bl.bus_id = b.id
    LEFT JOIN trips t ON t.id = bl.trip_id
    LEFT JOIN routes r ON r.id = bl.route_id
    LEFT JOIN stops ns ON ns.route_id = bl.route_id AND ns.position = bl.next_stop_index`
    // The server sends this static SQL on every parameterized live read.
    // The only comments are full-line, and literals contain no repeated whitespace.
    .replace(/^\s*--[^\n]*$/gm, '').replace(/\s+/g, ' ').trim();

function unpackLiveRow(row: WireLiveRow): LiveRow {
  return {
    ...row,
    upcoming: row.upcoming?.map(([lat, lng, position, history]) => ({
      lat, lng, position,
      history: history && { basis: history[0], count: history[1], seconds: history[2], spread: history[3] }
    })),
    recent: row.recent?.map(([lat, lng, speed, accuracy, time]) => ({ lat, lng, speed, accuracy, time }))
  };
}

export const LIVE_SELECT = liveSelect(false);

export async function platformFleetSnapshot(db: Queryable, thresholds?: FreshnessThresholds) {
  const { rows } = await db.query<WireLiveRow>(`${liveSelect(true)} ORDER BY b.code, b.id`);
  const now = Date.now();
  return { buses: rows.map((row) => toBusLive(unpackLiveRow(row), now, thresholds)), serverTime: new Date(now).toISOString() };
}

/**
 * Re-read a bounded set of platform live bus states from authoritative rows.
 * Both bus and college must match; a tenant event is only an invalidation hint,
 * never trusted as a canonical platform payload.
 */
export async function platformBusProjection(db: Queryable, keys: readonly {collegeId:number;busId:number}[], thresholds?: FreshnessThresholds) {
  if (!keys.length || keys.length>64 || keys.some(k=>!Number.isSafeInteger(k.collegeId)||k.collegeId<1||!Number.isSafeInteger(k.busId)||k.busId<1)) {
    throw new Error('Invalid platform live projection keys');
  }
  const { rows } = await db.query<WireLiveRow>(
    `${liveSelect(true)} WHERE (b.college_id,b.id) IN (
      SELECT requested.college_id,requested.bus_id FROM unnest($1::bigint[],$2::bigint[]) AS requested(college_id,bus_id)
    ) ORDER BY b.id`, [keys.map(k=>k.collegeId),keys.map(k=>k.busId)]);
  const now=Date.now();
  return rows.map(row=>toBusLive(unpackLiveRow(row),now,thresholds));
}

export function toBusLive(row: LiveRow, nowMs: number = Date.now(), thresholds?: FreshnessThresholds): BusLive {
  const position: BusPosition | null =
    row.lat !== null && row.lng !== null && row.received_at
      ? {
          lat: row.lat,
          lng: row.lng,
          accuracyM: row.accuracy_m ?? 0,
          headingDeg: row.heading_deg,
          // Keep the raw sample for duplicate matching. A noisy or implausible
          // device velocity must not become a public speed readout.
          speedMps: row.speed_mps !== null && row.speed_mps <= TELEMETRY_LIMITS.maxSpeedMps &&
            row.accuracy_m !== null && row.accuracy_m <= (thresholds ?? DEFAULT_THRESHOLDS).poorAccuracyM
            ? row.speed_mps : null,
          recordedAt: (row.recorded_at ?? row.received_at).toISOString(),
          receivedAt: row.received_at.toISOString()
        }
      : null;
  const stopCount = row.stop_count;
  const completed = stopCount > 0 && row.next_stop_index >= stopCount;
  const { forecast, state, dwelling } = projectArrivals(position, row, nowMs, thresholds, row.trip_active, completed);
  const eta = forecast?.stops[0];
  return {
    busId: row.bus_id,
    busCode: row.bus_code,
    capacity: row.capacity,
    registrationNumber: row.registration_number,
    busStatus: row.bus_status,
    driverName: row.driver_name,
    passengerCount: row.passenger_count,
    routeId: row.route_id,
    routeCode: row.route_code,
    tripId: row.trip_id,
    tripActive: row.trip_active,
    source: row.source,
    nextStopIndex: row.next_stop_index,
    stopCount,
    nextStopName: row.next_stop_name,
    completed,
    forecastState: state,
    atStopPosition: dwelling && row.next_stop_index > 0 ? row.next_stop_index - 1 : null,
    forecast,
    etaToNextStopS: eta?.etaS ?? null,
    etaUncertaintyS: eta?.uncertaintyS ?? null,
    position,
    version: row.version,
    serverTime: new Date(nowMs).toISOString()
  };
}

export { assignedRecipient } from './liveAudience.js';

type ForecastHistory = Map<number, PackedHistory>;
type CachedStop = [number, number, number];
type HistoryCacheEntry = {
  route: number; trip: number; stop: number; epoch: string;
  from: string; until: string;
  stops: CachedStop[];
  stopCount: number;
  history: ForecastHistory;
  bytes: number;
};
type CachedLiveRow = WireLiveRow & {
  audience_driver_id: number | null;
  history_epoch: string; history_from: string | null;
  history_until: string | null; history_hit: boolean;
};

// A WeakMap isolates independent pools; one LRU per pool bounds all tenant/bus
// entries together, so a burst of tenants cannot grow memory without limit.
const forecastCaches = new WeakMap<Db, { entries: Map<string, HistoryCacheEntry>; bytes: number }>();
const MAX_HISTORY_BYTES = 1024 * 1024;
const MAX_HISTORY_ENTRIES = 256;
const MAX_CACHED_STOPS = 256;
function storeHistory(cache: { entries: Map<string, HistoryCacheEntry>; bytes: number }, key: string, entry?: HistoryCacheEntry) {
  const previous = cache.entries.get(key);
  if (previous) { cache.entries.delete(key); cache.bytes -= previous.bytes; }
  if (!entry || entry.bytes > MAX_HISTORY_BYTES) return;
  cache.entries.set(key, entry);
  cache.bytes += entry.bytes;
  while (cache.bytes > MAX_HISTORY_BYTES || cache.entries.size > MAX_HISTORY_ENTRIES) {
    const eldest = cache.entries.keys().next().value!;
    cache.bytes -= cache.entries.get(eldest)!.bytes;
    cache.entries.delete(eldest);
  }
}

function getCache(pool: Db) {
  let cache = forecastCaches.get(pool);
  if (!cache) { cache = { bytes: 0, entries: new Map() }; forecastCaches.set(pool, cache); }
  return cache;
}

function mergeCachedRow(
  cache: { entries: Map<string, HistoryCacheEntry>; bytes: number },
  key: string,
  previous: HistoryCacheEntry | undefined,
  current: CachedLiveRow
) {
  if (current.history_hit && previous) {
    const advanced = current.next_stop_index > previous.stop;
    const newRunning = advanced
      ? current.upcoming?.find((s) => s[2] === current.next_stop_index)?.[3] ?? null
      : null;
    const stops = advanced
      ? previous.stops.filter((s) => s[2] >= current.next_stop_index)
      : previous.stops;
    current.upcoming = stops.length
      ? stops.map(([lat, lng, position]): PackedStop => [
          lat, lng, position,
          advanced && position === current.next_stop_index
            ? newRunning
            : previous.history.get(position) ?? null
        ])
      : null;
    current.stop_count = previous.stopCount;
    if (cache.entries.get(key) === previous) {
      if (!advanced) storeHistory(cache, key, previous);
      else {
        const history: ForecastHistory = new Map();
        for (const [, , position, stats] of current.upcoming ?? []) if (stats) history.set(position, stats);
        storeHistory(cache, key, {
          ...previous,
          stop: current.next_stop_index,
          stops,
          history,
          bytes: 384 + stops.length * 48 + history.size * 128
        });
      }
    }
  } else if (cache.entries.get(key) === previous && current.history_from && current.history_until && current.route_id !== null &&
             current.trip_id !== null && (current.upcoming?.length ?? 0) <= MAX_CACHED_STOPS) {
    const history: ForecastHistory = new Map();
    const stops: CachedStop[] = [];
    for (const [lat, lng, position, stats] of current.upcoming ?? []) {
      stops.push([lat, lng, position]);
      if (stats) history.set(position, stats);
    }
    // Conservative byte accounting for JS objects/map slots, not wire size.
    storeHistory(cache, key, {
      route: current.route_id, trip: current.trip_id, stop: current.next_stop_index,
      epoch: current.history_epoch, from: current.history_from, until: current.history_until,
      stops, stopCount: current.stop_count ?? 0, history,
      bytes: 384 + stops.length * 48 + history.size * 128
    });
  } else if (cache.entries.get(key) === previous) {
    storeHistory(cache, key);
  }
}

async function queryCachedRows(db: Queryable, whereSql: string, params: unknown[] = []): Promise<LiveRow[]> {
  const scope = collegeDbScope(db);
  if (!scope) {
    const { rows } = await db.query<WireLiveRow>(`${LIVE_SELECT} ${whereSql} ORDER BY b.code`, params);
    return rows.map(unpackLiveRow);
  }
  const cache = getCache(scope.pool);
  const prefix = `${scope.collegeId}:`;
  const hBus: number[] = [];
  const hRoute: number[] = [];
  const hTrip: number[] = [];
  const hStop: number[] = [];
  const hEpoch: string[] = [];
  const hFrom: string[] = [];
  const hUntil: string[] = [];
  const prevByBus = new Map<number, HistoryCacheEntry>();
  for (const [key, entry] of cache.entries) {
    if (!key.startsWith(prefix)) continue;
    const busId = Number(key.slice(prefix.length));
    prevByBus.set(busId, entry);
    hBus.push(busId);
    hRoute.push(entry.route);
    hTrip.push(entry.trip);
    hStop.push(entry.stop);
    hEpoch.push(entry.epoch);
    hFrom.push(entry.from);
    hUntil.push(entry.until);
  }
  const offset = params.length;
  const { rows } = await db.query<CachedLiveRow>(
    `SELECT (x.payload).*, x.history_epoch, x.history_from, x.history_until, x.history_hit
       FROM (
         SELECT b.id, row_number() OVER (ORDER BY b.code) AS ord
           FROM buses b
           JOIN bus_live bl ON bl.bus_id = b.id
           LEFT JOIN routes r ON r.id = bl.route_id
          ${whereSql ? `${whereSql} AND` : 'WHERE'} b.archived_at IS NULL
       ) target
       LEFT JOIN unnest(
         $${offset + 1}::bigint[], $${offset + 2}::bigint[], $${offset + 3}::bigint[],
         $${offset + 4}::int[], $${offset + 5}::uuid[], $${offset + 6}::timestamptz[], $${offset + 7}::timestamptz[]
       ) AS h(bus_id, route_id, trip_id, stop_idx, epoch, valid_from, valid_until) ON h.bus_id = target.id
       CROSS JOIN LATERAL campus_tenant.live_bus_projection_cached_v2(
         target.id, h.route_id, h.trip_id, h.stop_idx, h.epoch, h.valid_from, h.valid_until
       ) x
      ORDER BY target.ord`,
    [...params, hBus, hRoute, hTrip, hStop, hEpoch, hFrom, hUntil]
  );
  for (const row of rows) mergeCachedRow(cache, `${scope.collegeId}:${row.bus_id}`, prevByBus.get(row.bus_id), row);
  return rows.map(unpackLiveRow);
}

export async function getBusLive(db: Queryable, busId: number, thresholds?: FreshnessThresholds): Promise<BusLive | null> {
  const scope = collegeDbScope(db);
  let row: (WireLiveRow & { audience_driver_id: number | null }) | undefined;
  if (scope) {
    const cache = getCache(scope.pool);
    const key = `${scope.collegeId}:${busId}`;
    const previous = cache.entries.get(key);
    const { rows: [current] } = await db.query<CachedLiveRow>(
      `SELECT (x.payload).*, x.history_epoch, x.history_from, x.history_until, x.history_hit
         FROM campus_tenant.live_bus_projection_cached_v2($1,$2,$3,$4,$5,$6,$7) x`,
      [busId, previous?.route ?? null, previous?.trip ?? null, previous?.stop ?? null,
        previous?.epoch ?? null, previous?.from ?? null, previous?.until ?? null]
    );
    if (current) mergeCachedRow(cache, key, previous, current);
    row = current;
  } else {
    const result = await db.query<WireLiveRow & { audience_driver_id: number | null }>(
      `${liveSelect(false, true)} WHERE b.id = $1`, [busId]);
    row = result.rows[0];
  }
  if (!row) return null;
  const bus = toBusLive(unpackLiveRow(row), undefined, thresholds);
  if (row.audience_driver_id != null) recordAssignedRecipient(bus, row.audience_driver_id);
  return bus;
}

/** Latest state of every bus on a route, for the first paint and for resubscription. Administrators only: it includes
 * disabled buses. Student views use studentRouteSnapshot. */
export async function routeSnapshot(db: Queryable, routeId: number, thresholds?: FreshnessThresholds): Promise<BusLive[]> {
  const rows = await queryCachedRows(db, 'WHERE bl.route_id = $1', [routeId]);
  return rows.map((r) => toBusLive(r, undefined, thresholds));
}

/** A driver can observe live data only for the bus on their own active assignment. */
export async function driverRouteSnapshot(db: Queryable, routeId: number, driverId: number, thresholds?: FreshnessThresholds): Promise<BusLive[] | null> {
  const rows = await queryCachedRows(db, `WHERE bl.route_id = $1 AND r.status = 'active' AND EXISTS (
      SELECT 1 FROM assignments a WHERE a.bus_id = b.id AND a.route_id = $1 AND a.driver_id = $2 AND a.active
    )`, [routeId, driverId]);
  return rows.length ? rows.map((row) => toBusLive(row, undefined, thresholds)) : null;
}

/**
 * The one definition of student availability, used by the fleet list and by a single route view:
 *  - the bus is enabled and its route is active;
 *  - a current assignment (active, on the same route as bus_live.route_id) names an enabled driver.
 * bus_live.route_id alone is not evidence of availability: a stale or seeded value with no current assignment must
 * not expose an unassigned bus.
 */
const STUDENT_AVAILABILITY = `
  b.status = 'active' AND r.status = 'active' AND bl.route_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM assignments a JOIN users u ON u.id = a.driver_id
       WHERE a.bus_id = b.id AND a.route_id = bl.route_id AND a.active AND u.status = 'active'
    )`;

export async function studentFleetRows(db: Queryable): Promise<LiveRow[]> {
  return queryCachedRows(db, `WHERE ${STUDENT_AVAILABILITY}`);
}

/** Buses a student may see on one route. Same availability rule as the fleet list, scoped to the route. */
export async function studentRouteSnapshot(db: Queryable, routeId: number, thresholds?: FreshnessThresholds): Promise<BusLive[]> {
  const rows = await queryCachedRows(db, `WHERE bl.route_id = $1 AND ${STUDENT_AVAILABILITY}`, [routeId]);
  return rows.map((r) => toBusLive(r, undefined, thresholds));
}

export async function fleetRows(db: Queryable): Promise<LiveRow[]> {
  return queryCachedRows(db, '');
}

export interface FleetSetupSummary {
  enabledBuses: number;
  enabledBusesWithoutAssignment: number;
  studentVisibleBuses: number;
}

/** College-scoped setup counts, using the exact student fleet selection without computing ETAs. */
export const FLEET_SETUP_SQL = `SELECT
        (SELECT count(*)::int FROM buses b
          WHERE b.status = 'active' AND b.archived_at IS NULL) AS "enabledBuses",
        (SELECT count(*)::int FROM buses b
          WHERE b.status = 'active' AND b.archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.bus_id = b.id AND a.active)
        ) AS "enabledBusesWithoutAssignment",
        (SELECT count(*)::int FROM buses b
           JOIN bus_live bl ON bl.bus_id = b.id
           JOIN routes r ON r.id = bl.route_id
          WHERE b.archived_at IS NULL AND ${STUDENT_AVAILABILITY}
        ) AS "studentVisibleBuses"`;

export async function fleetSetupSummary(db: Queryable): Promise<FleetSetupSummary> {
  const { rows: [counts] } = await db.query<FleetSetupSummary>(FLEET_SETUP_SQL);
  return counts!;
}
