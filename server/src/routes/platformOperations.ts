import { readdirSync } from 'node:fs';
import { computeTrackingStatus } from '@campusbus/shared';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Config } from '../config.js';
import { collegeDb, platformCollegeDb, withTransaction, type Db } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { fail, idParam, parseBody, trimmed } from '../lib/http.js';
import { PLATFORM_ABSOLUTE_MS, PLATFORM_IDLE_MS } from '../lib/sessions.js';
import { requirePlatform, requireRecentAuth } from '../middleware/auth.js';
import type { LiveHub } from '../realtime/hub.js';
import { getRoute } from '../services/catalog.js';
import { recordDriverNotification } from '../services/driverNotifications.js';
import { clearLiveAssignments } from '../services/liveAssignment.js';
import { assignVehicle, assignmentCreate, replaceRouteSchedules, replaceRouteStops, schedulesReplace, stopsReplace } from '../services/transportAdmin.js';
import { publishBusChanges, sanitizeMeta } from '../services/platformUsers.js';

const list = z.object({
  collegeId: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
  filter: z.string().trim().max(80).default('')
});
const auditList = list.extend({
  outcome: z.enum(['refused', 'succeeded']).optional()
});
const PAGE_SIZE = 25;
const confirm = z.strictObject({ reason: trimmed(3, 280) });
const announcement = z.strictObject({
  collegeIds: z.array(z.number().int().positive()).min(1).max(250),
  title: trimmed(1, 120), body: trimmed(1, 2_000), severity: z.enum(['info', 'alert']),
  expiresAt: z.iso.datetime().optional()
});

const queries = {
  routes: `SELECT r.id, r.code, r.name, r.status, c.name AS college, c.id AS "collegeId",
    (SELECT count(*) FROM schedules s WHERE s.route_id = r.id) AS schedules
    FROM routes r JOIN colleges c ON c.id = r.college_id WHERE ($1::bigint IS NULL OR c.id = $1)
      AND (r.name ILIKE $2 OR r.code ILIKE $2) ORDER BY c.name, r.code, r.id`,
  trips: `SELECT t.id, t.status, t.source, t.end_reason AS "endReason", t.started_at AS "startedAt", t.ended_at AS "endedAt",
     b.code AS bus, r.code AS route, u.full_name AS driver, c.name AS college, t.planned_departure AS "plannedDeparture"
     FROM trips t JOIN buses b ON b.id = t.bus_id JOIN users u ON u.id = t.driver_id
     JOIN routes r ON r.id = t.route_id JOIN colleges c ON c.id = t.college_id
     WHERE ($1::bigint IS NULL OR c.id = $1) AND t.status ILIKE $2
     ORDER BY t.started_at DESC, t.id DESC`,
  assignments: `SELECT a.id, a.active, b.code AS bus, r.code AS route, u.full_name AS driver, c.name AS college
     FROM assignments a JOIN buses b ON b.id = a.bus_id JOIN users u ON u.id = a.driver_id
     JOIN routes r ON r.id = a.route_id JOIN colleges c ON c.id = a.college_id
     WHERE ($1::bigint IS NULL OR c.id = $1) AND (CASE WHEN a.active THEN 'active' ELSE 'ended' END) ILIKE $2
     ORDER BY a.active DESC, a.id DESC`,
  incidents: `SELECT i.id, i.type, i.status, i.note, i.created_at AS "createdAt", i.resolved_at AS "resolvedAt",
     b.code AS bus, u.full_name AS reporter, resolver.full_name AS resolver, c.name AS college
     FROM incidents i JOIN buses b ON b.id = i.bus_id JOIN users u ON u.id = i.reported_by
     JOIN colleges c ON c.id = i.college_id
     LEFT JOIN users resolver ON resolver.id = COALESCE(i.platform_resolved_by, i.resolved_by)
     WHERE ($1::bigint IS NULL OR c.id = $1) AND i.status ILIKE $2
     ORDER BY (i.status = 'open') DESC, i.created_at DESC, i.id DESC`,
  announcements: `SELECT a.id, a.title, a.body, a.severity, (a.published AND a.archived_at IS NULL) AS published, a.archived_at AS "archivedAt", a.expires_at AS "expiresAt",
     a.created_at AS "createdAt", c.name AS college
     FROM announcements a JOIN colleges c ON c.id = a.college_id
     WHERE ($1::bigint IS NULL OR c.id = $1) AND a.title ILIKE $2
     ORDER BY a.created_at DESC, a.id DESC`,
  audit: `SELECT e.id, e.action, e.entity, e.entity_id AS "entityId", e.created_at AS "createdAt",
     u.full_name AS actor, c.name AS college, e.meta
     FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id
     LEFT JOIN colleges c ON c.id = COALESCE(e.college_id,
       CASE WHEN jsonb_typeof(e.meta->'collegeId') = 'number' AND (e.meta->>'collegeId') ~ '^[0-9]{1,16}$' THEN (e.meta->>'collegeId')::bigint END)
     WHERE ($1::bigint IS NULL OR c.id = $1) AND (e.action ILIKE $2 OR e.entity ILIKE $2 OR e.meta->>'requestId' ILIKE $2)
       AND ($5::text IS NULL OR e.meta->>'outcome' = $5)
     ORDER BY e.created_at DESC, e.id DESC`
};

export function platformOperationsRouter(db: Db, hub: LiveHub, config: Config): Router {
  const router = Router();
  const protectedPaths = ['/routes', '/trips', '/assignments', '/incidents', '/announcements', '/audit', '/system-health', '/settings'];
  router.use(protectedPaths, requirePlatform());

  for (const [resource, query] of Object.entries(queries)) {
    router.get(`/${resource}`, async (req, res) => {
      const params = resource === 'audit' ? parseBody(auditList, req.query) : parseBody(list, req.query);
      const { collegeId, filter, offset } = params;
      const escaped = filter.replace(/[\\%_]/g, (c) => `\\${c}`);
      const values: unknown[] = [collegeId ?? null, `%${escaped}%`, PAGE_SIZE + 1, offset];
      if (resource === 'audit') values.push('outcome' in params ? params.outcome ?? null : null);
      const result = await db.query(`${query} LIMIT $3 OFFSET $4`, values);
      const items = result.rows.slice(0, PAGE_SIZE).map(({ meta, ...row }) =>
        resource === 'audit' ? { ...row, meta: sanitizeMeta(meta) } : row);
      res.json({ items, hasMore: result.rows.length > PAGE_SIZE, offset, limit: PAGE_SIZE });
    });
  }

  router.get('/routes/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const { rows: [scope] } = await db.query<{ college_id: number }>('SELECT college_id FROM routes WHERE id = $1', [id]);
    const route = scope && await getRoute(collegeDb(db, scope.college_id), id, true);
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  async function lockActiveCollege(c: PoolClient, id: number) {
    const result = await c.query("SELECT id FROM colleges WHERE id = $1 AND status = 'active' FOR SHARE", [id]);
    if (!result.rowCount) throw fail(409, 'COLLEGE_NOT_ACTIVE', 'Choose an active college.');
  }

  async function routeCollege(id: number): Promise<number> {
    const { rows: [route] } = await db.query<{ college_id: number }>('SELECT college_id FROM routes WHERE id = $1', [id]);
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    return route.college_id;
  }

  router.post('/routes', requireRecentAuth(), async (req, res) => {
    const body = parseBody(z.strictObject({ collegeId: z.number().int().positive(), code: trimmed(1, 30), name: trimmed(1, 120) }), req.body);
    const scoped = platformCollegeDb(db, body.collegeId);
    const routeId = await withTransaction(scoped, async (c) => {
      await lockActiveCollege(c, body.collegeId);
      const { rows: [route] } = await c.query<{ id: number }>('INSERT INTO routes (code, name) VALUES ($1, $2) RETURNING id', [body.code, body.name])
        .catch((err: { code?: string }) => {
          if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'This college already has a route with the same code.');
          throw err;
        });
      await auditPlatform(c, req.user!.id, 'platform.route_created', 'route', route!.id, { collegeId: body.collegeId, code: body.code });
      return route!.id;
    });
    hub.publishOperation(body.collegeId, 'transport');
    hub.invalidateStudentFleet(body.collegeId);
    res.status(201).json({ route: await getRoute(scoped, routeId, true) });
  });

  router.patch('/routes/:id', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(z.strictObject({ name: trimmed(1, 120), status: z.enum(['active', 'disabled']) }), req.body);
    const collegeId = await routeCollege(id);
    const scoped = platformCollegeDb(db, collegeId);
    await withTransaction(scoped, async (c) => {
      await lockActiveCollege(c, collegeId);
      const { rows: [route] } = await c.query<{ name: string; status: string }>('SELECT name, status FROM routes WHERE id = $1 FOR UPDATE', [id]);
      if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (body.status === 'disabled' && route.status !== 'disabled') {
        const inUse = await c.query("SELECT 1 FROM assignments WHERE route_id = $1 AND active UNION ALL SELECT 1 FROM trips WHERE route_id = $1 AND status = 'active' LIMIT 1", [id]);
        if (inUse.rowCount) throw fail(409, 'ROUTE_IN_SERVICE', 'End running trips and release assignments before disabling this route.');
      }
      await c.query('UPDATE routes SET name = $2, status = $3, updated_at = now() WHERE id = $1', [id, body.name, body.status]);
      await auditPlatform(c, req.user!.id, 'platform.route_updated', 'route', id, { collegeId, from: route.status, to: body.status });
    });
    hub.publishOperation(collegeId, 'transport');
    hub.invalidateStudentFleet(collegeId);
    res.json({ route: await getRoute(scoped, id, true) });
  });

  router.put('/routes/:id/stops', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(stopsReplace, req.body);
    const collegeId = await routeCollege(id);
    const scoped = platformCollegeDb(db, collegeId);
    await withTransaction(scoped, async (c) => {
      await lockActiveCollege(c, collegeId);
      await replaceRouteStops(c, id, body);
      await auditPlatform(c, req.user!.id, 'platform.route_stops_replaced', 'route', id, { collegeId, count: body.stops.length });
    });
    hub.publishOperation(collegeId, 'transport');
    hub.invalidateStudentFleet(collegeId);
    res.json({ route: await getRoute(scoped, id, true) });
  });

  router.put('/routes/:id/schedules', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schedulesReplace, req.body);
    const collegeId = await routeCollege(id);
    const scoped = platformCollegeDb(db, collegeId);
    await withTransaction(scoped, async (c) => {
      await lockActiveCollege(c, collegeId);
      await replaceRouteSchedules(c, id, body);
      await auditPlatform(c, req.user!.id, 'platform.route_schedules_replaced', 'route', id, { collegeId, count: body.schedules.length });
    });
    hub.publishOperation(collegeId, 'transport');
    res.json({ route: await getRoute(scoped, id, true) });
  });

  router.get('/assignments/options/:collegeId', async (req, res) => {
    const c = collegeDb(db, idParam(req.params.collegeId));
    const [drivers, buses, routes] = await Promise.all([
      c.query("SELECT id, full_name AS label FROM users WHERE role = 'driver' AND status = 'active' ORDER BY full_name, id"),
      c.query("SELECT id, code AS label FROM buses WHERE status = 'active' AND archived_at IS NULL ORDER BY code, id"),
      c.query("SELECT id, code || ' · ' || name AS label FROM routes WHERE status = 'active' ORDER BY code, id")
    ]);
    res.json({ drivers: drivers.rows, buses: buses.rows, routes: routes.rows });
  });

  router.post('/assignments', requireRecentAuth(), async (req, res) => {
    const { collegeId, ...body } = parseBody(assignmentCreate.extend({ collegeId: z.number().int().positive() }), req.body);
    const scoped = platformCollegeDb(db, collegeId);
    const created = await withTransaction(scoped, async (c) => {
      await lockActiveCollege(c, collegeId);
      const result = await assignVehicle(c, body);
      await auditPlatform(c, req.user!.id, 'platform.assignment_created', 'assignment', result.id,
        { collegeId, driverId: body.driverId, busId: body.busId, routeId: body.routeId });
      if (result.replaced) await auditPlatform(c, req.user!.id, 'platform.assignment_released', 'assignment',
        body.replacesAssignmentId!, { collegeId, replacedBy: result.id });
      return result;
    });
    const changes = [{ busId: body.busId, driverId: body.driverId, previousRouteId: created.previousRouteId }];
    if (created.replaced) {
      const previous = created.replaced;
      if (previous.bus_id !== body.busId) {
        await publishBusChanges(db, hub, collegeId, [{ busId: previous.bus_id, previousRouteId: previous.previousRouteId }], config.thresholds);
      }
      if (previous.driver_id !== body.driverId || previous.route_id !== body.routeId) hub.releaseDriverRoute(previous.driver_id, previous.route_id);
    }
    await publishBusChanges(db, hub, collegeId, changes, config.thresholds);
    hub.notifyUser(body.driverId, 'assignment:assigned', { busId: body.busId, routeId: body.routeId });
    hub.publishOperation(collegeId, 'transport');
    res.status(201).json({ assignmentId: created.id });
  });

  router.post('/trips/:id/end', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const { reason } = parseBody(confirm, req.body);
    const ended = await withTransaction(db, async (c) => {
      const { rows: [trip] } = await c.query<{ bus_id: number; driver_id: number; college_id: number; status: string }>(
        'SELECT bus_id, driver_id, college_id, status FROM trips WHERE id = $1 FOR UPDATE', [id]);
      if (!trip) throw fail(404, 'NOT_FOUND', 'Trip not found.');
      if (trip.status !== 'active') return null;
      await c.query("UPDATE trips SET status = 'ended', end_reason = 'administrative', ended_at = now() WHERE id = $1", [id]);
      await c.query('UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now() WHERE trip_id = $1', [id]);
      await auditPlatform(c, req.user!.id, 'platform.trip_ended', 'trip', id, { reason, collegeId: trip.college_id });
      return trip;
    });
    if (ended) {
      await publishBusChanges(db, hub, ended.college_id, [{ busId: ended.bus_id, driverId: ended.driver_id }], config.thresholds);
      hub.publishOperation(ended.college_id, 'transport');
      hub.notifyUser(ended.driver_id, 'trip:ended', {});
    }
    res.status(204).end();
  });

  router.post('/assignments/:id/release', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const { reason } = parseBody(confirm, req.body);
    const result = await withTransaction(db, async (c) => {
      const { rows: [a] } = await c.query<{ bus_id: number; driver_id: number; route_id: number; college_id: number; active: boolean }>(
        'SELECT bus_id, driver_id, route_id, college_id, active FROM assignments WHERE id = $1 FOR UPDATE', [id]);
      if (!a) throw fail(404, 'NOT_FOUND', 'Assignment not found.');
      if (!a.active) return null;
      const running = await c.query("SELECT 1 FROM trips WHERE assignment_id = $1 AND status = 'active'", [id]);
      if (running.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the running trip before releasing this assignment.');
      await c.query('UPDATE assignments SET active = false, ended_at = now() WHERE id = $1', [id]);
      await recordDriverNotification(c, { driverId: a.driver_id, assignmentId: id, kind: 'revoked' });
      const [cleared] = await clearLiveAssignments(c, [a.bus_id]);
      await auditPlatform(c, req.user!.id, 'platform.assignment_released', 'assignment', id, { reason, collegeId: a.college_id });
      return { ...a, previousRouteId: cleared?.previousRouteId ?? null };
    });
    if (result) {
      hub.publishOperation(result.college_id, 'transport');
      hub.releaseDriverRoute(result.driver_id, result.route_id);
      await publishBusChanges(db, hub, result.college_id, [{ busId: result.bus_id, previousRouteId: result.previousRouteId }], config.thresholds);
    }
    res.status(204).end();
  });

  router.post('/incidents/:id/resolve', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const { reason } = parseBody(confirm, req.body);
    const collegeId = await withTransaction(db, async (c) => {
      const { rows: [incident] } = await c.query<{ college_id: number; status: string }>(
        'SELECT college_id, status FROM incidents WHERE id = $1 FOR UPDATE', [id]);
      if (!incident) throw fail(404, 'NOT_FOUND', 'Incident not found.');
      if (incident.status !== 'open') return null;
      await c.query("UPDATE incidents SET status = 'resolved', resolved_at = now(), platform_resolved_by = $2 WHERE id = $1", [id, req.user!.id]);
      await auditPlatform(c, req.user!.id, 'platform.incident_resolved', 'incident', id, { reason, collegeId: incident.college_id });
      return incident.college_id;
    });
    if (collegeId !== null) hub.publishOperation(collegeId, 'incidents');
    res.status(204).end();
  });

  router.post('/announcements', requireRecentAuth(), async (req, res) => {
    const body = parseBody(announcement, req.body);
    if (body.expiresAt && Date.parse(body.expiresAt) <= Date.now()) throw fail(422, 'INVALID_EXPIRY', 'Choose a future expiry.');
    const ids = [...new Set(body.collegeIds)].sort((a, b) => a - b);
    await withTransaction(db, async (c) => {
      const targets = await c.query("SELECT id FROM colleges WHERE id = ANY($1::bigint[]) AND status = 'active' ORDER BY id FOR SHARE", [ids]);
      if (targets.rowCount !== ids.length) throw fail(409, 'COLLEGE_NOT_ACTIVE', 'Select active colleges only.');
      const { rows } = await c.query<{ id: number; college_id: number }>(
        `INSERT INTO announcements (college_id, platform_created_by, title, body, severity, expires_at)
         SELECT target, $2, $3, $4, $5, $6 FROM unnest($1::bigint[]) target RETURNING id, college_id`,
        [ids, req.user!.id, body.title, body.body, body.severity, body.expiresAt ?? null]);
      for (const row of rows) await auditPlatform(c, req.user!.id, 'platform.announcement_published', 'announcement', row.id, { collegeId: row.college_id, severity: body.severity });
    });
    hub.publishOperation(ids, 'announcements');
    res.status(201).json({ collegeCount: ids.length });
  });

  router.patch('/announcements/:id', requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const { published } = parseBody(z.strictObject({ published: z.boolean() }), req.body);
    const collegeId = await withTransaction(db, async (c) => {
      const { rows: [item] } = await c.query<{ college_id: number; archived: boolean }>(
        'SELECT college_id, archived_at IS NOT NULL AS archived FROM announcements WHERE id = $1 FOR UPDATE', [id]);
      if (!item) throw fail(404, 'NOT_FOUND', 'Announcement not found.');
      if (item.archived) throw fail(409, 'ARCHIVED', 'Restore this announcement before changing its visibility.');
      await c.query('UPDATE announcements SET published = $2 WHERE id = $1', [id, published]);
      await auditPlatform(c, req.user!.id, 'platform.announcement_visibility_changed', 'announcement', id, { collegeId: item.college_id, published });
      return item.college_id;
    });
    hub.publishOperation(collegeId, 'announcements');
    res.status(204).end();
  });

  router.get('/system-health', async (_req, res) => {
    const startedAt = Date.now();
    const expectedMigrations = readdirSync(new URL('../../migrations/', import.meta.url)).filter((file) => file.endsWith('.sql')).length;
    try {
      const { rows: [row] } = await db.query<{ applied: number }>('SELECT count(*)::int AS applied FROM schema_migrations');
      const databaseLatencyMs = Date.now() - startedAt;
      // Limit the snapshot to active trips and never transfer coordinates or identities.
      const { rows } = await db.query<{
        source: string; received_at: Date | null; recorded_at: Date | null; accuracy_m: number | null
      }>(`SELECT t.source, l.received_at, l.recorded_at, l.accuracy_m
          FROM trips t LEFT JOIN bus_live l ON l.bus_id = t.bus_id AND l.trip_id = t.id
            AND l.source = t.source AND l.trip_active
          WHERE t.status = 'active'`);
      const checkedAt = new Date();
      const signals = { live: 0, degraded: 0, stale: 0, unknown: 0, simulated: 0 };
      let latestAcceptedGps: Date | null = null;
      for (const fix of rows) {
        if (fix.source === 'simulated') { signals.simulated++; continue; }
        if (fix.received_at && (!latestAcceptedGps || fix.received_at > latestAcceptedGps)) {
          latestAcceptedGps = fix.received_at;
        }
        const status = computeTrackingStatus({
          tripActive: true, viewerConnected: true, nowMs: checkedAt.getTime(),
          lastAcceptedAtMs: fix.received_at?.getTime() ?? null,
          lastCapturedAtMs: fix.recorded_at?.getTime(), accuracyM: fix.accuracy_m, thresholds: config.thresholds
        });
        if (status === 'LIVE') signals.live++;
        else if (status === 'DEGRADED') signals.degraded++;
        else if (status === 'STALE') signals.stale++;
        else signals.unknown++;
      }
      // Managed databases can restrict statistics. A denied measurement is not an outage.
      const storage = await db.query<{
        databaseBytes: number; telemetryBytes: number; connections: number
      }>(`SELECT pg_database_size(current_database()) AS "databaseBytes",
                 pg_total_relation_size('telemetry_samples') AS "telemetryBytes",
                 numbackends AS connections FROM pg_stat_database WHERE datname = current_database()`)
        .then(result => result.rows[0] ?? null).catch(() => null);
      res.json({ database: 'reachable', databaseLatencyMs, migrationsApplied: row!.applied,
        activeTrackedTrips: rows.length - signals.simulated, latestAcceptedGps, signals, storage,
        processBytes: process.memoryUsage.rss(), telemetryRetentionDays: config.telemetryRetentionDays,
        migrationsExpected: expectedMigrations, uptimeSeconds: Math.floor(process.uptime()), checkedAt: checkedAt.toISOString() });
    } catch {
      res.status(503).json({ error: { code: 'DATABASE_CHECK_FAILED', message: 'The database check failed.' } });
    }
  });

  router.get('/settings', async (_req, res) => {
    res.json({ idleMinutes: PLATFORM_IDLE_MS / 60_000, absoluteHours: PLATFORM_ABSOLUTE_MS / 3_600_000,
      telemetryRetentionDays: config.telemetryRetentionDays, thresholds: config.thresholds });
  });

  return router;
}
