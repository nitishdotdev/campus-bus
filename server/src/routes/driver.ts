import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { INCIDENT_TYPES, TELEMETRY_SOURCES } from '@campusbus/shared';
import type { Config } from '../config.js';
import { collegeDb, withTransaction, type Db } from '../db.js';
import type { LiveHub } from '../realtime/hub.js';
import { fail, idParam, parseBody } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getBusLive } from '../services/live.js';
import { getRoute } from '../services/catalog.js';
import { listDriverNotifications, markAllDriverNotificationsRead, markDriverNotificationRead } from '../services/driverNotifications.js';
import { endTrip, recordTelemetry, startTrip, toTripSummary, type TripRow } from '../services/trips.js';
import { observeMeaningfulActivity, type ActivityFeature } from '../services/meaningfulActivity.js';
import type { RateLimits } from '../app.js';

const sourceSchema = z.enum(TELEMETRY_SOURCES);

const telemetrySchema = z.strictObject({
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  // Range checks happen in the domain validator so that the reason code is specific.
  lat: z.number(),
  lng: z.number(),
  accuracyM: z.number().min(0).max(10_000),
  recordedAt: z.string().min(10).max(40),
  headingDeg: z.number().min(0).max(360).nullable().optional(),
  speedMps: z.number().min(0).max(60).nullable().optional(),
  source: sourceSchema.default('production')
});

const incidentSchema = z.strictObject({
  type: z.enum(INCIDENT_TYPES),
  note: z.string().trim().max(500).optional()
});

export function driverRouter(deps: { db: Db; config: Config; hub: LiveHub; limits: RateLimits; activity?: (req: Request, feature: ActivityFeature) => Promise<void> | undefined }): Router {
  const { db: pool, config, hub, limits } = deps;
  const router = Router();
  router.use(requireAuth('driver'));

  const telemetryLimiter = rateLimit({
    windowMs: 60_000,
    limit: limits.telemetryPerMinute,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `driver:${req.user?.id ?? 'anon'}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Location updates are arriving too quickly.' } }
  });

  const tripDeps = (db: Db, driverId: number, collegeId: number) =>
    ({ db, config, publish: (bus: Parameters<LiveHub['publishBus']>[0]) => hub.publishBus(bus, collegeId, driverId) });

  router.get('/assignment', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    // Read the assignment, stops and trip on one tenant-bound connection. A
    // replacement cannot interleave and return a new trip beside the old bus.
    const snapshot = await withTransaction(db, async (c) => {
      const { rows } = await c.query<{
        id: number;
        bus_id: number;
        bus_code: string;
        driver_acknowledged_at: Date | null;
        bus_capacity: number;
        bus_status: string;
        bus_registration_number: string | null;
        route_id: number;
        route_code: string;
        route_name: string;
      }>(
        `SELECT a.id, a.driver_acknowledged_at, a.bus_id, b.code AS bus_code, b.capacity AS bus_capacity, b.status AS bus_status,
                b.registration_number AS bus_registration_number,
                a.route_id, r.code AS route_code, r.name AS route_name
           FROM assignments a JOIN buses b ON b.id = a.bus_id JOIN routes r ON r.id = a.route_id
          WHERE a.driver_id = $1 AND a.active FOR SHARE OF a`,
        [req.user!.id]
      );
      const a = rows[0];
      const route = a ? await getRoute(c, a.route_id, false, req.user!.id) : null;
      const trip = a ? await c.query<TripRow>(
        "SELECT * FROM trips WHERE driver_id = $1 AND assignment_id = $2 AND status = 'active' LIMIT 1",
        [req.user!.id, a.id]
      ) : null;
      return {
        assignment: a
          ? { id: a.id, acknowledgedAt: a.driver_acknowledged_at, busId: a.bus_id, busCode: a.bus_code, routeId: a.route_id, routeCode: a.route_code, routeName: a.route_name }
          : null,
        bus: a ? { capacity: a.bus_capacity, status: a.bus_status, registrationNumber: a.bus_registration_number } : null,
        route,
        activeTrip: trip?.rows[0] ? toTripSummary(trip.rows[0]) : null,
        telemetryIntervalMs: 5000
      };
    });
    res.json(snapshot);
  });

  // Explicit, optional acceptance. Identify the exact assignment the driver saw so a delayed
  // click cannot accept its replacement. Existing assignments and trip-start permissions are unchanged.
  router.post('/assignments/:id/acknowledge', async (req, res) => {
    const me = req.user!;
    const id = idParam(req.params.id);
    parseBody(z.strictObject({}), req.body ?? {});
    const result = await withTransaction(collegeDb(pool, me.collegeId), async (c) => {
      const { rows: [assignment] } = await c.query<{ driver_acknowledged_at: Date | null }>(
        'SELECT driver_acknowledged_at FROM assignments WHERE id = $1 AND driver_id = $2 AND active FOR UPDATE',
        [id, me.id]
      );
      if (!assignment) throw fail(404, 'NOT_FOUND', 'Current assignment not found.');
      if (assignment.driver_acknowledged_at) return { acknowledgedAt: assignment.driver_acknowledged_at, changed: false };
      const { rows: [row] } = await c.query<{ at: Date }>(
        'UPDATE assignments SET driver_acknowledged_at = now() WHERE id = $1 AND driver_id = $2 AND active RETURNING driver_acknowledged_at AS at',
        [id, me.id]
      );
      await audit(c, me.id, 'assignment.acknowledged', 'assignment', id);
      return { acknowledgedAt: row!.at, changed: true };
    });
    if (result.changed) {
      hub.notifyUser(me.id, 'assignment:acknowledged', {});
      hub.publishOperation(me.collegeId, 'transport');
    }
    res.json({ acknowledgedAt: result.acknowledgedAt });
  });

  // Persistent assignment notifications. They remain here when the driver is offline and are read at sign-in.
  router.get('/notifications', async (req, res) => {
    res.json(await listDriverNotifications(collegeDb(pool, req.user!.collegeId), req.user!.id));
  });

  router.post('/notifications/read-all', async (req, res) => {
    await markAllDriverNotificationsRead(collegeDb(pool, req.user!.collegeId), req.user!.id);
    res.json({ ok: true });
  });

  router.post('/notifications/:id/read', async (req, res) => {
    await markDriverNotificationRead(collegeDb(pool, req.user!.collegeId), req.user!.id, idParam(req.params.id));
    res.json({ ok: true });
  });

  /**
   * The signed-in driver's own trips, newest first. Only rows with driver_id = the caller
   * are read, so another driver's history is never returned.
   */
  router.get('/trips', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const q = parseBody(
      z.strictObject({
        status: z.enum(['all', 'active', 'ended']).default('all'),
        limit: z.coerce.number().int().min(1).max(50).default(20),
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
      }),
      req.query
    );
    const params: unknown[] = [req.user!.id];
    let statusClause = '';
    if (q.status !== 'all') {
      params.push(q.status);
      statusClause = `AND t.status = $${params.length}`;
    }
    params.push(q.limit, q.offset);
    const { rows } = await db.query<{
      id: number;
      status: 'active' | 'ended';
      source: 'production' | 'simulated';
      started_at: string;
      ended_at: string | null;
      next_stop_index: number;
      bus_code: string;
      route_code: string;
      route_name: string;
      total: number;
    }>(
      `SELECT t.id, t.status, t.source, t.started_at, t.ended_at, t.next_stop_index,
              b.code AS bus_code, r.code AS route_code, r.name AS route_name,
              count(*) OVER() AS total
         FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
        WHERE t.driver_id = $1 ${statusClause}
        ORDER BY t.started_at DESC, t.id DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const total = rows[0] ? Number(rows[0].total) : 0;
    res.json({
      items: rows.map(({ total: _total, ...t }) => ({
        id: t.id,
        status: t.status,
        source: t.source,
        startedAt: new Date(t.started_at).toISOString(),
        endedAt: t.ended_at ? new Date(t.ended_at).toISOString() : null,
        busCode: t.bus_code,
        routeCode: t.route_code,
        routeName: t.route_name,
        nextStopIndex: t.next_stop_index
      })),
      total,
      limit: q.limit,
      offset: q.offset
    });
  });

  router.post('/trips', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(z.strictObject({
      source: sourceSchema.default('production'),
      scheduleId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      assignmentId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
    }), req.body ?? {});
    const trip = await startTrip(tripDeps(db, req.user!.id, req.user!.collegeId), req.user!.id, body.source, body.scheduleId, body.assignmentId);
    if (trip.source === 'production') {
      if (deps.activity) void deps.activity(req, 'production_trip_started'); else void observeMeaningfulActivity(pool, config, req.user!, 'production_trip_started');
    }
    hub.publishOperation(req.user!.collegeId, 'transport');
    res.status(201).json({ trip });
  });

  router.post('/trips/:id/telemetry', telemetryLimiter, async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const tripId = idParam(req.params.id);
    const s = parseBody(telemetrySchema, req.body);
    const result = await recordTelemetry(tripDeps(db, req.user!.id, req.user!.collegeId), req.user!.id, tripId, {
      seq: s.seq,
      lat: s.lat,
      lng: s.lng,
      accuracyM: s.accuracyM,
      recordedAt: s.recordedAt,
      headingDeg: s.headingDeg ?? null,
      speedMps: s.speedMps ?? null,
      source: s.source
    });
    res.json({
      accepted: result.accepted,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.acceptedAt ? { acceptedAt: result.acceptedAt } : {}),
      nextStopIndex: result.nextStopIndex,
      completed: result.completed,
      serverTime: new Date().toISOString()
    });
  });

  router.put('/trips/:id/occupancy', async (req, res) => {
    const me = req.user!;
    const db = collegeDb(pool, me.collegeId);
    const id = idParam(req.params.id);
    const { passengers } = parseBody(z.strictObject({ passengers: z.number().int().min(0).max(200) }), req.body);
    const busId = await withTransaction(db, async (client) => {
      const { rows } = await client.query<{ id: number; capacity: number }>(
        `SELECT b.id, b.capacity FROM buses b JOIN trips t ON t.bus_id = b.id
         WHERE t.id = $1 AND t.driver_id = $2 AND t.status = 'active' FOR UPDATE OF b`,
        [id, me.id]
      );
      const bus = rows[0];
      if (!bus) throw fail(404, 'NOT_FOUND', 'Active trip not found.');
      if (passengers > bus.capacity) throw fail(422, 'CAPACITY_EXCEEDED', 'Passenger count exceeds bus capacity.');
      const update = await client.query(
        `UPDATE trips SET passenger_count = $3, occupancy_reported_at = now()
         WHERE id = $1 AND driver_id = $2 AND status = 'active'`, [id, me.id, passengers]
      );
      if (!update.rowCount) throw fail(404, 'NOT_FOUND', 'Active trip not found.');
      await client.query('UPDATE bus_live SET version = version + 1, updated_at = now() WHERE bus_id = $1 AND trip_id = $2', [bus.id, id]);
      return bus.id;
    });
    const bus = await getBusLive(db, busId, config.thresholds);
    if (bus) hub.publishBus(bus, me.collegeId, me.id);
    res.json({ passengers });
  });

  router.post('/trips/:id/end', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const trip = await endTrip(tripDeps(db, req.user!.id, req.user!.collegeId), req.user!.id, idParam(req.params.id));
    hub.notifyUser(req.user!.id, 'trip:ended', {});
    hub.publishOperation(req.user!.collegeId, 'transport');
    res.json({ trip });
  });

  router.post('/incidents', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(incidentSchema, req.body);
    // Resolve both links in one snapshot. A concurrent replacement must not
    // attach the new assignment's trip to the previous bus.
    const inserted = await db.query(
      `INSERT INTO incidents (type, bus_id, trip_id, reported_by, note)
       SELECT $1, a.bus_id, t.id, a.driver_id, $3
         FROM assignments a LEFT JOIN trips t ON t.assignment_id = a.id AND t.status = 'active'
        WHERE a.driver_id = $2 AND a.active
       RETURNING id, type, status, note, created_at AS "createdAt"`,
      [body.type, req.user!.id, body.note || null]
    );
    if (!inserted.rowCount) throw fail(409, 'NO_ASSIGNMENT', 'You do not have an active bus assignment.');
    hub.publishOperation(req.user!.collegeId, 'incidents');
    res.status(201).json({ incident: inserted.rows[0] });
  });

  return router;
}
