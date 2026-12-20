import type { PoolClient } from 'pg';
import type { BusLive, TelemetrySource } from '@campusbus/shared';
import { advanceProgress, haversineMeters, validateSample, type LatLng, type PreviousSample, type RejectReason } from '@campusbus/shared';
import type { Config } from '../config.js';
import { withTransaction, type Db } from '../db.js';
import { fail } from '../lib/http.js';
import { getBusLive } from './live.js';
import { assertUserCollegeActive } from './collegeLifecycle.js';

export interface TripSummary {
  id: number;
  busId: number;
  routeId: number;
  source: TelemetrySource;
  status: 'active' | 'ended';
  startedAt: string;
  endedAt: string | null;
  nextStopIndex: number;
  lastSeq: number | null;
}

export interface TripRow {
  id: number;
  driver_id: number;
  bus_id: number;
  route_id: number;
  source: TelemetrySource;
  status: 'active' | 'ended';
  started_at: Date;
  ended_at: Date | null;
  next_stop_index: number;
  departed_stop_index: number | null;
  candidate_index: number | null;
  candidate_since: Date | null;
  last_seq: number | null;
  last_recorded_at: Date | null;
  last_lat: number | null;
  last_lng: number | null;
  last_accuracy_m: number | null;
}

export function toTripSummary(t: TripRow): TripSummary {
  return {
    id: t.id,
    busId: t.bus_id,
    routeId: t.route_id,
    source: t.source,
    status: t.status,
    startedAt: t.started_at.toISOString(),
    endedAt: t.ended_at ? t.ended_at.toISOString() : null,
    nextStopIndex: t.next_stop_index,
    lastSeq: t.last_seq
  };
}

function routeCompleted(nextStopIndex: number, stopCount: number): boolean {
  return stopCount > 0 && nextStopIndex >= stopCount;
}

export interface TelemetryResult {
  accepted: boolean;
  /** Original server receipt time, only for a new fix or an exact replay of a stored fix. */
  acceptedAt?: string;
  reason?: RejectReason;
  nextStopIndex: number;
  completed: boolean;
}

export interface TripServiceDeps {
  db: Db;
  config: Config;
  publish: (bus: BusLive) => void;
}

/**
 * Starts a trip for the driver's active assignment. The assignment row is locked,
 * so concurrent start requests run one after another: exactly one succeeds and the
 * rest find the active trip and receive 409.
 */
export async function startTrip(
  deps: TripServiceDeps,
  driverId: number,
  source: TelemetrySource,
  scheduleId?: number,
  assignmentId?: number
): Promise<TripSummary> {
  const trip = await withTransaction(deps.db, async (c) => {
    await assertUserCollegeActive(c, driverId);
    // Match assignment creation: lock the driver, then the bus, before taking assignment/route locks.
    // Archival locks this same bus until commit. Recheck the assignment because a revocation may
    // have happened while waiting. NO KEY UPDATE still permits unrelated historical FK references.
    const driver = await c.query(
      "SELECT id FROM users WHERE id = $1 AND role = 'driver' AND status = 'active' FOR NO KEY UPDATE",
      [driverId]
    );
    if (!driver.rowCount) throw fail(403, 'DRIVER_DISABLED', 'An active driver account is required to start a trip.');
    const { rows: [bus] } = await c.query<{ id: number; status: string; archived: boolean }>(
      `SELECT b.id, b.status, b.archived_at IS NOT NULL AS archived FROM buses b
        WHERE b.id = (SELECT bus_id FROM assignments WHERE driver_id = $1 AND active)
        FOR NO KEY UPDATE OF b`, [driverId]
    );
    if (!bus) throw fail(409, 'NO_ASSIGNMENT', 'You do not have an active bus assignment.');
    if (bus.archived) throw fail(409, 'BUS_ARCHIVED', 'Your bus is archived. Contact the transport office.');
    if (bus.status !== 'active') throw fail(409, 'BUS_DISABLED', 'Your bus is disabled. Contact the transport office.');
    const { rows: [asg] } = await c.query<{ id: number; bus_id: number; route_id: number; route_status: string }>(
      `SELECT a.id, a.bus_id, a.route_id, r.status AS route_status
         FROM assignments a JOIN routes r ON r.id = a.route_id
        WHERE a.driver_id = $1 AND a.bus_id = $2 AND a.active
        FOR SHARE OF r
        FOR UPDATE OF a`,
      [driverId, bus.id]
    );
    if (!asg) throw fail(409, 'NO_ASSIGNMENT', 'You do not have an active bus assignment.');
    // Compare against the locked assignment, never select an assignment
    // supplied by the client. Older clients may omit this precondition.
    if (assignmentId !== undefined && asg.id !== assignmentId) {
      throw fail(409, 'ASSIGNMENT_CHANGED', 'Your assignment changed. Review the new bus and route before starting.');
    }
    if (asg.route_status !== 'active') throw fail(409, 'ROUTE_DISABLED', 'Your route is disabled. Contact the transport office.');
    if (source === 'simulated' && !deps.config.simulatedGpsAllowed) {
      throw fail(403, 'SIMULATION_DISABLED', 'Simulated GPS is not available in this environment.');
    }
    const active = await c.query<{ id: number }>(
      "SELECT id FROM trips WHERE (driver_id = $1 OR bus_id = $2) AND status = 'active' LIMIT 1",
      [driverId, asg.bus_id]
    );
    if (active.rows[0]) {
      throw fail(409, 'TRIP_ALREADY_ACTIVE', 'A trip is already active for you or your bus.', { tripId: active.rows[0].id });
    }
    let schedule: { departure_time: string; service_date: string } | undefined;
    if (scheduleId !== undefined) {
      const scheduled = await c.query<{ departure_time: string; service_date: string }>(
        `SELECT departure_time, to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS service_date
         FROM schedules WHERE id = $1 AND route_id = $2
           AND extract(isodow FROM now() AT TIME ZONE 'Asia/Kolkata')::smallint = ANY(days)
         FOR SHARE`, [scheduleId, asg.route_id]
      );
      schedule = scheduled.rows[0];
      if (!schedule) throw fail(404, 'NOT_FOUND', 'No such departure is scheduled for this route today.');
      const cancelled = await c.query(
        "SELECT 1 FROM service_notices WHERE schedule_id = $1 AND service_date = $2 AND status = 'cancelled'",
        [scheduleId, schedule.service_date]
      );
      if (cancelled.rowCount) throw fail(409, 'TRIP_CANCELLED', 'This published departure was cancelled by your college.');
    }
    const inserted = await c.query<TripRow>(
      `INSERT INTO trips (assignment_id, driver_id, bus_id, route_id, source, status, schedule_id, service_date, planned_departure)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8) RETURNING *`,
      [asg.id, driverId, asg.bus_id, asg.route_id, source, scheduleId ?? null, schedule?.service_date ?? null, schedule?.departure_time ?? null]
    );
    const t = inserted.rows[0]!;
    const activated = await c.query(
      `UPDATE bus_live
          SET route_id = $2, trip_id = $3, trip_active = true, source = $4,
              lat = NULL, lng = NULL, accuracy_m = NULL, heading_deg = NULL, speed_mps = NULL,
              recorded_at = NULL, received_at = NULL, next_stop_index = 0,
              version = version + 1, updated_at = now()
        WHERE bus_id = $1 AND NOT trip_active`,
      [asg.bus_id, asg.route_id, t.id, source]
    );
    if (activated.rowCount !== 1) {
      throw fail(409, 'ASSIGNMENT_CHANGED', 'The bus state changed. Refresh your assignment before starting.');
    }
    return t;
  });
  const live = await getBusLive(deps.db, trip.bus_id, deps.config.thresholds);
  if (live) deps.publish(live);
  return toTripSummary(trip);
}

/** Loads the driver's own trip under a row lock. Other drivers' trips look like missing ones. */
async function ownTripForUpdate(c: PoolClient, driverId: number, tripId: number): Promise<TripRow> {
  const { rows } = await c.query<TripRow>('SELECT * FROM trips WHERE id = $1 AND driver_id = $2 FOR UPDATE', [tripId, driverId]);
  const t = rows[0];
  if (!t) throw fail(404, 'NOT_FOUND', 'Trip not found.');
  return t;
}

export interface SampleInput {
  seq: number;
  lat: number;
  lng: number;
  accuracyM: number;
  recordedAt: string;
  headingDeg?: number | null;
  speedMps?: number | null;
  source: TelemetrySource;
}

// Three normal five-second uploads. Do not bridge a longer GPS outage.
const CONTINUITY_MS = 15_000;

interface ProgressWindow {
  stops: [lat: number, lng: number, id: number][];
  history: [seq: number, lat: number, lng: number, accuracyM: number, recordedAtMs: number][];
}

/**
 * Only the predecessor, target and successor matter. Keep the same
 * tenant-scoped evidence but use positional PostgreSQL arrays on this
 * hot path so repeated property names do not cross the wire.
 */
async function progressWindow(c: PoolClient, trip: TripRow, offset: number, historyLimit: number) {
  const { rows: [row] } = await c.query<ProgressWindow>(
    `SELECT ARRAY(SELECT ARRAY[lat, lng, id::float8] FROM stops
      WHERE route_id = $1 AND position >= $2 ORDER BY position LIMIT 3) AS stops,
      ARRAY(SELECT ARRAY[seq::float8, lat, lng, accuracy_m, (extract(epoch FROM recorded_at) * 1000)::float8]
      FROM telemetry_samples WHERE trip_id = $3 ORDER BY seq DESC LIMIT $4) AS history`,
    [trip.route_id, offset, trip.id, historyLimit]
  );
  return {
    stops: row!.stops.map(([lat, lng, id]): LatLng & { id: number } => ({ lat, lng, id })),
    history: row!.history.map(([seq, lat, lng, accuracyM, recordedAtMs]): PreviousSample => ({
      seq, lat, lng, accuracyM, recordedAtMs
    }))
  };
}

/**
 * Called only at a production arrival, departure or loss of continuity.
 * A device outage makes the outgoing leg ineligible, even if a later fix
 * matches the next fence. The next arrival can still seed a fresh leg.
 */
async function recordStopEvidence(
  c: PoolClient,
  trip: TripRow,
  fixTime: Date,
  gap: boolean,
  departed: boolean,
  arrival: { stopId: number; at: Date } | null
) {
  if (trip.next_stop_index > 0 && (gap || departed)) {
    await c.query(
      `UPDATE trip_stop_arrivals
          SET outgoing_gap = outgoing_gap OR $3,
              departed_at = CASE WHEN $4::timestamptz > arrived_at THEN $4 ELSE departed_at END
        WHERE trip_id = $1 AND position = $2 AND NOT outgoing_gap`,
      [trip.id, trip.next_stop_index - 1, gap, departed && !gap ? fixTime : null]
    );
  }
  if (!arrival) return;
  // The very first arrival (including after a rolling upgrade or purge)
  // carries no duration. Never substitute the scheduled time for evidence.
  await c.query(
    `INSERT INTO trip_stop_arrivals
       (trip_id, route_id, position, stop_id, arrived_at, previous_stop_id, segment_seconds, previous_dwell_seconds)
     SELECT $1, $2, $3, $4, $5, prior.stop_id,
            round(extract(epoch FROM $5::timestamptz - prior.arrived_at))::integer,
            CASE WHEN prior.departed_at <= $5
              THEN round(extract(epoch FROM prior.departed_at - prior.arrived_at))::integer END
       FROM (VALUES (1)) AS anchor(n)
       LEFT JOIN trip_stop_arrivals prior
         ON prior.trip_id = $1 AND prior.position = $3::integer - 1
        AND NOT prior.outgoing_gap
        AND prior.arrived_at BETWEEN $5::timestamptz - interval '1 hour' AND $5::timestamptz - interval '1 second'`,
    [trip.id, trip.route_id, trip.next_stop_index, arrival.stopId, arrival.at]
  );
}

/**
 * Validates and stores one GPS sample for an active trip. Work happens under a row
 * lock on the trip, so ordering and stop progression are serialised per trip.
 * A repeated seq is reported as an idempotent duplicate (accepted: false, not an error).
 */
export async function recordTelemetry(
  deps: TripServiceDeps,
  driverId: number,
  tripId: number,
  s: SampleInput,
  nowMs: number = Date.now()
): Promise<TelemetryResult & { busId?: number }> {
  const outcome = await withTransaction(deps.db, async (c) => {
    await assertUserCollegeActive(c, driverId);
    const t = await ownTripForUpdate(c, driverId, tripId);
    if (t.status !== 'active') throw fail(409, 'TRIP_NOT_ACTIVE', 'This trip has ended. Start a new trip to share location.');
    if (s.source !== t.source) throw fail(422, 'SOURCE_MISMATCH', 'Telemetry source does not match this trip.');

    const prev: PreviousSample | null =
      t.last_seq !== null && t.last_lat !== null && t.last_lng !== null && t.last_recorded_at
        ? {
            seq: t.last_seq,
            lat: t.last_lat,
            lng: t.last_lng,
            accuracyM: t.last_accuracy_m ?? 0,
            recordedAtMs: t.last_recorded_at.getTime()
          }
        : null;
    const verdict = validateSample(
      { seq: s.seq, lat: s.lat, lng: s.lng, accuracyM: s.accuracyM, recordedAt: s.recordedAt },
      prev,
      nowMs
    );
    const recordedAt = new Date(Date.parse(s.recordedAt));
    if (!verdict.ok) {
      if (verdict.reason === 'DUPLICATE') {
        // A different sender can collide on seq. Confirm the persisted payload before
        // reporting its original receipt; a retry must not make an old fix newly live.
        const { rows: [state] } = await c.query<{ received_at: Date | null; stop_count: number }>(
          `SELECT (SELECT received_at FROM telemetry_samples
                    WHERE trip_id = $1 AND seq = $2 AND recorded_at = $3
                      AND lat = $4 AND lng = $5 AND accuracy_m = $6
                      AND heading_deg IS NOT DISTINCT FROM $7 AND speed_mps IS NOT DISTINCT FROM $8 AND source = $9) AS received_at,
                  (SELECT count(*)::integer FROM stops WHERE route_id = $10) AS stop_count`,
          [t.id, s.seq, recordedAt, s.lat, s.lng, s.accuracyM, s.headingDeg ?? null, s.speedMps ?? null, s.source, t.route_id]
        );
        return {
          accepted: false, reason: 'DUPLICATE' as const, nextStopIndex: t.next_stop_index,
          completed: routeCompleted(t.next_stop_index, state!.stop_count),
          ...(state?.received_at ? { acceptedAt: state.received_at.toISOString() } : {})
        };
      }
      throw fail(422, verdict.reason, `Telemetry rejected: ${verdict.reason}.`);
    }

    // Device clocks may lag slightly at departure. A cached fix from an
    // earlier journey must not seed a new trip or its first stop candidate.
    if (recordedAt.getTime() < t.started_at.getTime() - 60_000) {
      throw fail(422, 'STALE_TIMESTAMP', 'This location predates the trip. Wait for a new GPS fix.');
    }

    const offset = Math.max(0, t.next_stop_index - 1);
    const atMs = recordedAt.getTime();
    // The normal sender reports every five seconds. Two observations on
    // either side of a prolonged outage do not establish continuous dwell.
    const gap = s.source === 'production' && prev !== null && atMs - prev.recordedAtMs > CONTINUITY_MS;
    const candidate = !gap && t.candidate_index === t.next_stop_index && t.candidate_since
      ? { index: t.next_stop_index - offset, sinceMs: t.candidate_since.getTime() }
      : null;
    const confirming = candidate && atMs - candidate.sinceMs >= deps.config.geofence.dwellMs;
    const { stops, history } = await progressWindow(c, t, offset,
      confirming ? 32 : s.source === 'production' && prev ? 4 : 0);

    // Pairwise checks alone allow a noisy intermediate fix to bridge
    // physically impossible movement between two precise measurements.
    // Reuse the same distance, time and endpoint uncertainty rules.
    if (s.source === 'production') {
      for (const anchor of history) {
        if (atMs - anchor.recordedAtMs > CONTINUITY_MS) break;
        if (anchor.seq === prev?.seq || anchor.accuracyM > deps.config.thresholds.poorAccuracyM) continue;
        const check = validateSample(s, anchor, nowMs);
        if (!check.ok && check.reason === 'IMPLAUSIBLE_SPEED') {
          throw fail(422, check.reason, 'Location conflicts with recent GPS fixes. Wait for a new fix.');
        }
      }
    }

    // If a high-rate burst displaced the entry fix from the bounded
    // history, restart the dwell rather than inferring missing evidence.
    const incompleteDwell = s.source === 'production' && candidate && confirming &&
      !history.some(fix => fix.recordedAtMs === candidate.sinceMs);
    const progress = advanceProgress(
      stops,
      {
        nextIndex: t.next_stop_index - offset,
        departedPrevious: t.departed_stop_index === t.next_stop_index - 1,
        candidate: incompleteDwell ? null : candidate
      },
      { lat: s.lat, lng: s.lng, accuracyM: s.accuracyM, speedMps: s.speedMps, recordedAtMs: atMs },
      deps.config.geofence,
      history
    );
    const nextIndex = progress.nextIndex + offset;
    // advanceProgress stops once the cursor reaches the terminus. Still
    // record departure so a later stationary fix cannot revive "At stop".
    const terminal = stops[progress.nextIndex - 1];
    if (s.source === 'production' && terminal && progress.nextIndex === stops.length &&
        nextIndex === t.next_stop_index && !progress.departedPrevious &&
        s.accuracyM <= deps.config.geofence.maxAccuracyM &&
        haversineMeters(terminal, s) > deps.config.geofence.radiusM + s.accuracyM) {
      progress.departedPrevious = true;
    }

    // All writes share the locked trip and one database round trip.
    // The mutation of bus_live is gated by the same active assignment,
    // driver and tenant as the raw sample. A failed gate rolls everything back.
    const { rows: [receipt] } = await c.query<{ received_at: Date }>(
      `WITH sample AS (
         INSERT INTO telemetry_samples
           (trip_id, seq, lat, lng, accuracy_m, heading_deg, speed_mps, recorded_at, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *
       ), cursor_update AS (
         UPDATE trips t
            SET last_seq = s.seq, last_recorded_at = s.recorded_at, last_lat = s.lat, last_lng = s.lng,
                last_accuracy_m = s.accuracy_m, next_stop_index = $10, candidate_index = $11,
                candidate_since = $12, departed_stop_index = $13
           FROM sample s
          WHERE t.id = s.trip_id AND t.status = 'active' AND t.driver_id = $14
          RETURNING t.id, t.bus_id, t.route_id, t.assignment_id, t.driver_id, t.next_stop_index
       )
       UPDATE bus_live bl
          SET lat = s.lat, lng = s.lng, accuracy_m = s.accuracy_m, heading_deg = s.heading_deg,
              speed_mps = s.speed_mps, recorded_at = s.recorded_at, received_at = s.received_at,
              next_stop_index = t.next_stop_index, version = bl.version + 1, updated_at = now()
         FROM cursor_update t
         JOIN sample s ON s.trip_id = t.id
         JOIN assignments a ON a.id = t.assignment_id AND a.active
           AND a.driver_id = t.driver_id AND a.route_id = t.route_id AND a.bus_id = t.bus_id
         JOIN users u ON u.id = a.driver_id AND u.status = 'active' AND u.role = 'driver'
        WHERE bl.bus_id = t.bus_id AND bl.trip_id = t.id AND bl.trip_active
          AND bl.route_id = t.route_id AND bl.source = s.source
       RETURNING bl.received_at`,
      [
        t.id, s.seq, s.lat, s.lng, s.accuracyM, s.headingDeg ?? null, s.speedMps ?? null, recordedAt, s.source,
        nextIndex, progress.candidate ? progress.candidate.index + offset : null,
        progress.candidate ? new Date(progress.candidate.sinceMs) : null,
        progress.departedPrevious ? nextIndex - 1 : null, driverId
      ]
    );
    // Acknowledge only after both the raw record and its live projection
    // have succeeded. Throwing rolls back the entire ingestion transaction.
    if (!receipt) {
      throw fail(409, 'TRIP_NOT_ACTIVE', 'This trip is no longer live. Refresh your assignment.');
    }

    if (s.source === 'production') {
      const departed = !!progress.departedPrevious && t.departed_stop_index !== t.next_stop_index - 1;
      const arrival = nextIndex > t.next_stop_index ? {
        stopId: stops[t.next_stop_index - offset]!.id,
        at: candidate && !incompleteDwell ? new Date(candidate.sinceMs) : recordedAt
      } : null;
      if (arrival || departed || gap) await recordStopEvidence(c, t, recordedAt, gap, departed, arrival);
    }

    return {
      accepted: true,
      acceptedAt: receipt.received_at.toISOString(),
      nextStopIndex: nextIndex,
      completed: routeCompleted(progress.nextIndex, stops.length),
      busId: t.bus_id
    };
  });

  if (outcome.accepted && outcome.busId !== undefined) {
    const live = await getBusLive(deps.db, outcome.busId, deps.config.thresholds);
    if (live) deps.publish(live);
  }
  return outcome;
}

/** Ends a trip. Idempotent: ending an already-ended trip returns it unchanged. */
export async function endTrip(deps: TripServiceDeps, driverId: number, tripId: number): Promise<TripSummary> {
  const result = await withTransaction(deps.db, async (c) => {
    const t = await ownTripForUpdate(c, driverId, tripId);
    if (t.status === 'ended') return { trip: t, changed: false };
    // The driver can end early. Only admit a run to segment history if the
    // original ordered route was observed in full, without missing legs.
    // A later route edit cannot turn a short run into a complete one.
    const updated = await c.query<TripRow>(
      `UPDATE trips t
          SET status = 'ended', ended_at = now(), end_reason = 'completed',
              all_stops_confirmed = t.source = 'production' AND t.next_stop_index > 0 AND (
                SELECT count(*) = t.next_stop_index
                   AND count(a.stop_id) = t.next_stop_index
                   AND count(a.segment_seconds) = t.next_stop_index - 1
                  FROM stops s
                  LEFT JOIN trip_stop_arrivals a
                    ON a.trip_id = t.id AND a.position = s.position AND a.stop_id = s.id
                 WHERE s.route_id = t.route_id
              )
        WHERE t.id = $1 RETURNING t.*`,
      [t.id]
    );
    await c.query(
      `UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now()
        WHERE bus_id = $1 AND trip_id = $2`,
      [t.bus_id, t.id]
    );
    return { trip: updated.rows[0]!, changed: true };
  });
  if (result.changed) {
    const live = await getBusLive(deps.db, result.trip.bus_id, deps.config.thresholds);
    if (live) deps.publish(live);
  }
  return toTripSummary(result.trip);
}
