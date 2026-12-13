import { z } from 'zod';
import type { PoolClient } from 'pg';
import { fail, trimmed } from '../lib/http.js';
import { recordDriverNotification } from './driverNotifications.js';
import { clearLiveAssignments } from './liveAssignment.js';

const idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour, Asia/Kolkata)');

const stopFields = z.strictObject({
  position: z.number().int().min(0).max(199),
  name: trimmed(1, 120),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180)
});
export const newStops = z.array(stopFields).min(2).max(200);
export const stopsReplace = z.strictObject({
  stops: z.array(stopFields.extend({ id: idSchema.optional() })).min(2).max(200)
});

export const schedulesReplace = z.strictObject({
  schedules: z
    .array(
      z.strictObject({
        departureTime: clock,
        arrivalTime: clock.nullable().optional(),
        direction: trimmed(1, 60).nullable().optional(),
        days: z.array(z.number().int().min(1).max(7)).min(1).max(7)
      })
    )
    .max(50)
});

export const assignmentCreate = z.strictObject({ driverId: idSchema, busId: idSchema, routeId: idSchema, replacesAssignmentId: idSchema.optional() });

export async function replaceRouteStops(c: PoolClient, id: number, body: z.infer<typeof stopsReplace>) {
  const positions = body.stops.map((s) => s.position).sort((a, b) => a - b);
  const contiguous = positions.every((p, i) => p === i);
  if (!contiguous) {
    throw fail(400, 'INVALID_STOP_ORDER', 'Stop positions must be unique and run 0, 1, 2, ... without gaps.');
  }
  const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
  if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
  const live = await c.query("SELECT 1 FROM trips WHERE route_id = $1 AND status = 'active'", [id]);
  if (live.rowCount) throw fail(409, 'ROUTE_IN_SERVICE', 'Stops cannot change while a trip is active on this route.');
  // A boarding preference references the stop ID, not its position. Do not replace retained rows.
  type Stop = z.infer<typeof stopFields>;
  const existing = (await c.query<Stop & { id: number }>(
    'SELECT id, position, name, lat, lng FROM stops WHERE route_id = $1 FOR UPDATE', [id]
  )).rows;
  const previous = new Set(existing.map((s) => s.id));
  const next = [...body.stops].sort((a, b) => a.position - b.position).map((s) => ({ ...s }));
  const retained = new Set<number>();
  for (const s of next) {
    if (s.id === undefined) continue;
    if (!previous.has(s.id) || retained.has(s.id))
      throw fail(400, 'INVALID_STOP_ID', 'Existing stop IDs must be unique and belong to this route.');
    retained.add(s.id);
  }
  if (retained.size === 0) {
    // Old editors do not send IDs. Preserve a stop only when its exact identity is unambiguous.
    const key = (s: Stop) => JSON.stringify([s.name, s.lat, s.lng]);
    const old = new Map<string, number | null>();
    for (const s of existing) old.set(key(s), old.has(key(s)) ? null : s.id);
    const requested = new Map<string, number>();
    for (const s of next) requested.set(key(s), (requested.get(key(s)) ?? 0) + 1);
    for (const s of next) {
      const match = old.get(key(s));
      if (match != null && requested.get(key(s)) === 1) { s.id = match; retained.add(match); }
    }
  }
  await c.query('DELETE FROM stops WHERE route_id = $1 AND NOT (id = ANY($2::bigint[]))', [id, [...retained]]);
  const kept = next.filter((s) => s.id !== undefined);
  if (kept.length) {
    // Immediate UNIQUE(route_id, position) requires a collision-free temporary range for swaps.
    const occupied = new Set(existing.map((s) => s.position));
    let start = 200;
    while (kept.some((_, i) => occupied.has(start + i))) start += kept.length;
    const ids = kept.map((s) => s.id);
    await c.query(`UPDATE stops s SET position = v.pos FROM unnest($2::bigint[], $3::int[]) v(id,pos)
      WHERE s.route_id = $1 AND s.id = v.id`, [id, ids, kept.map((_, i) => start + i)]);
    await c.query(`UPDATE stops s SET position=v.pos, name=v.name, lat=v.lat, lng=v.lng
      FROM unnest($2::bigint[], $3::int[], $4::text[], $5::float8[], $6::float8[]) v(id,pos,name,lat,lng)
      WHERE s.route_id=$1 AND s.id=v.id`, [id, ids, kept.map((s) => s.position), kept.map((s) => s.name),
        kept.map((s) => s.lat), kept.map((s) => s.lng)]);
  }
  const added = next.filter((s) => s.id === undefined);
  if (added.length) await c.query(`INSERT INTO stops (route_id, position, name, lat, lng)
    SELECT $1, pos, name, lat, lng FROM unnest($2::int[], $3::text[], $4::float8[], $5::float8[]) v(pos,name,lat,lng)
    ORDER BY pos`, [id, added.map((s) => s.position), added.map((s) => s.name), added.map((s) => s.lat), added.map((s) => s.lng)]);
  // Stop count and next-stop labels are versioned fields on BusLive.
  await c.query('UPDATE bus_live SET version = version + 1, updated_at = now() WHERE route_id = $1', [id]);
}

export async function replaceRouteSchedules(c: PoolClient, id: number, body: z.infer<typeof schedulesReplace>) {
  const times = body.schedules.map((s) => s.departureTime);
  if (new Set(times).size !== times.length) {
    throw fail(400, 'DUPLICATE_DEPARTURE', 'Each departure time may appear only once per route.');
  }
  const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
  if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
  await c.query('DELETE FROM schedules WHERE route_id = $1 AND NOT (departure_time = ANY($2::time[]))', [id, times]);
  for (const s of body.schedules) {
    const days = [...new Set(s.days)].sort((a, b) => a - b);
    const updated = await c.query('UPDATE schedules SET days = $3, arrival_time = $4, direction = $5 WHERE route_id = $1 AND departure_time = $2', [id, s.departureTime, days, s.arrivalTime ?? null, s.direction ?? null]);
    if (!updated.rowCount) {
      await c.query('INSERT INTO schedules (route_id, departure_time, days, arrival_time, direction) VALUES ($1, $2, $3, $4, $5)', [id, s.departureTime, days, s.arrivalTime ?? null, s.direction ?? null]);
    }
  }
}

export async function assignVehicle(c: PoolClient, body: z.infer<typeof assignmentCreate>) {
  // Lock the driver and bus rows so that two administrators assigning the same driver or bus cannot both pass the checks.
  // The unique indexes on assignments remain the final guard.
  const driver = await c.query<{ role: string; status: string }>('SELECT role, status FROM users WHERE id = $1 FOR UPDATE', [body.driverId]);
  if (driver.rows[0]?.role !== 'driver') throw fail(422, 'INVALID_DRIVER', 'Selected user is not a driver.');
  if (driver.rows[0].status !== 'active') throw fail(409, 'DRIVER_DISABLED', 'Selected driver is disabled.');
  const bus = await c.query<{ status: string; archived: boolean }>('SELECT status, archived_at IS NOT NULL AS archived FROM buses WHERE id = $1 FOR UPDATE', [body.busId]);
  if (!bus.rows[0]) throw fail(404, 'NOT_FOUND', 'Bus not found.');
  if (bus.rows[0].archived) throw fail(409, 'BUS_ARCHIVED', 'Selected bus has been deleted.');
  if (bus.rows[0].status !== 'active') throw fail(409, 'BUS_DISABLED', 'Selected bus is disabled.');
  const route = await c.query<{ status: string }>('SELECT status FROM routes WHERE id = $1 FOR SHARE', [body.routeId]);
  if (!route.rows[0]) throw fail(404, 'NOT_FOUND', 'Route not found.');
  if (route.rows[0].status !== 'active') throw fail(409, 'ROUTE_DISABLED', 'Selected route is disabled.');
  let replaced: { bus_id: number; driver_id: number; route_id: number; previousRouteId: number | null } | null = null;
  if (body.replacesAssignmentId !== undefined) {
    const old = await c.query<{ bus_id: number; driver_id: number; route_id: number }>(
      'SELECT bus_id, driver_id, route_id FROM assignments WHERE id = $1 AND active FOR UPDATE',
      [body.replacesAssignmentId]
    );
    const assignment = old.rows[0];
    if (!assignment) throw fail(409, 'ASSIGNMENT_CHANGED', 'This assignment is no longer active. Refresh the list and try again.');
    const running = await c.query("SELECT 1 FROM trips WHERE assignment_id = $1 AND status = 'active'", [body.replacesAssignmentId]);
    if (running.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the current trip before replacing this assignment.');
    if (assignment.bus_id === body.busId && assignment.driver_id === body.driverId && assignment.route_id === body.routeId) {
      throw fail(409, 'ASSIGNMENT_UNCHANGED', 'Choose a different bus, driver, or route.');
    }
    await c.query('UPDATE assignments SET active = false, ended_at = now() WHERE id = $1', [body.replacesAssignmentId]);
    await recordDriverNotification(c, { driverId: assignment.driver_id, assignmentId: body.replacesAssignmentId, kind: 'revoked' });
    const [cleared] = await clearLiveAssignments(c, [assignment.bus_id]);
    replaced = { ...assignment, previousRouteId: cleared?.previousRouteId ?? null };
  }
  const busTrip = await c.query('SELECT 1 FROM trips WHERE bus_id = $1 AND status = \'active\'', [body.busId]);
  if (busTrip.rowCount) throw fail(409, 'BUS_TRIP_ACTIVE', 'This bus is on an active trip.');
  const inserted = await c.query<{ id: number }>(
    'INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3) RETURNING id',
    [body.driverId, body.busId, body.routeId]
  );
  await recordDriverNotification(c, { driverId: body.driverId, assignmentId: inserted.rows[0]!.id, kind: 'assigned' });
  const previous = await c.query<{ route_id: number | null }>('SELECT route_id FROM bus_live WHERE bus_id = $1 FOR UPDATE', [body.busId]);
  const previousRouteId = replaced?.bus_id === body.busId ? replaced.previousRouteId : previous.rows[0]?.route_id ?? null;
  await c.query(
    `UPDATE bus_live SET route_id = $2, trip_id = NULL, source = NULL,
            lat = NULL, lng = NULL, accuracy_m = NULL, heading_deg = NULL, speed_mps = NULL,
            recorded_at = NULL, received_at = NULL, next_stop_index = 0,
            version = version + 1, updated_at = now()
      WHERE bus_id = $1 AND NOT trip_active`,
    [body.busId, body.routeId]
  );
  return { ...inserted.rows[0]!, previousRouteId, replaced };
}
