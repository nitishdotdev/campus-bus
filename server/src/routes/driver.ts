import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { INCIDENT_TYPES, TELEMETRY_SOURCES } from '@campusbus/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { LiveHub } from '../realtime/hub.js';
import { fail, idParam, parseBody } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { getRoute } from '../services/catalog.js';
import { endTrip, recordTelemetry, startTrip, toTripSummary, type TripRow } from '../services/trips.js';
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

export function driverRouter(deps: { db: Db; config: Config; hub: LiveHub; limits: RateLimits }): Router {
  const { db, config, hub, limits } = deps;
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

  const tripDeps = { db, config, publish: (bus: Parameters<LiveHub['publishBus']>[0]) => hub.publishBus(bus) };

  router.get('/assignment', async (req, res) => {
    const { rows } = await db.query<{
      id: number;
      bus_id: number;
      bus_code: string;
      route_id: number;
      route_code: string;
      route_name: string;
    }>(
      `SELECT a.id, a.bus_id, b.code AS bus_code, a.route_id, r.code AS route_code, r.name AS route_name
         FROM assignments a JOIN buses b ON b.id = a.bus_id JOIN routes r ON r.id = a.route_id
        WHERE a.driver_id = $1 AND a.active`,
      [req.user!.id]
    );
    const a = rows[0];
    const route = a ? await getRoute(db, a.route_id, false) : null;
    const trip = await db.query<TripRow>(
      "SELECT * FROM trips WHERE driver_id = $1 AND status = 'active' LIMIT 1",
      [req.user!.id]
    );
    res.json({
      assignment: a
        ? { id: a.id, busId: a.bus_id, busCode: a.bus_code, routeId: a.route_id, routeCode: a.route_code, routeName: a.route_name }
        : null,
      route,
      activeTrip: trip.rows[0] ? toTripSummary(trip.rows[0]) : null,
      telemetryIntervalMs: 5000
    });
  });

  router.post('/trips', async (req, res) => {
    const body = parseBody(z.strictObject({ source: sourceSchema.default('production') }), req.body ?? {});
    const trip = await startTrip(tripDeps, req.user!.id, body.source);
    res.status(201).json({ trip });
  });

  router.post('/trips/:id/telemetry', telemetryLimiter, async (req, res) => {
    const tripId = idParam(req.params.id);
    const s = parseBody(telemetrySchema, req.body);
    const result = await recordTelemetry(tripDeps, req.user!.id, tripId, {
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
      nextStopIndex: result.nextStopIndex,
      completed: result.completed,
      serverTime: new Date().toISOString()
    });
  });

  router.post('/trips/:id/end', async (req, res) => {
    const trip = await endTrip(tripDeps, req.user!.id, idParam(req.params.id));
    res.json({ trip });
  });

  router.post('/incidents', async (req, res) => {
    const body = parseBody(incidentSchema, req.body);
    const { rows } = await db.query<{ bus_id: number }>(
      'SELECT bus_id FROM assignments WHERE driver_id = $1 AND active',
      [req.user!.id]
    );
    const asg = rows[0];
    if (!asg) throw fail(409, 'NO_ASSIGNMENT', 'You do not have an active bus assignment.');
    const trip = await db.query<{ id: number }>(
      "SELECT id FROM trips WHERE driver_id = $1 AND status = 'active' LIMIT 1",
      [req.user!.id]
    );
    const inserted = await db.query(
      `INSERT INTO incidents (type, bus_id, trip_id, reported_by, note)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, type, status, note, created_at AS "createdAt"`,
      [body.type, asg.bus_id, trip.rows[0]?.id ?? null, req.user!.id, body.note || null]
    );
    res.status(201).json({ incident: inserted.rows[0] });
  });

  return router;
}
