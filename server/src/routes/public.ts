import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import { collegeDb, withTransaction, type Db } from '../db.js';
import { fail, idParam, parseBody } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { getRoute, listRoutes } from '../services/catalog.js';
import { observeMeaningfulActivity, type ActivityFeature } from '../services/meaningfulActivity.js';
import { driverRouteSnapshot, routeSnapshot, studentFleetRows, studentRouteSnapshot, toBusLive } from '../services/live.js';

export function publicRouter(deps: { db: Db; config: Config; activity?: (req: Request, feature: ActivityFeature) => Promise<void> | undefined }): Router {
  const { db: pool, config } = deps;
  const router = Router();

  // Non-secret settings the client needs to match server behaviour.
  router.get('/config', (_req, res) => {
    res.json({
      thresholds: config.thresholds,
      geofenceRadiusM: config.geofence.radiusM,
      telemetryIntervalMs: 5000,
      simulatedGpsAllowed: config.simulatedGpsAllowed,
      timeZone: 'Asia/Kolkata'
    });
  });

  router.get('/campus', requireAuth(), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const { rows } = await db.query(
      'SELECT name, transport_email AS "transportEmail", chat_retention_days AS "chatRetentionDays" FROM colleges WHERE id = $1', [user.collegeId]
    );
    if (!rows[0]) throw fail(404, 'NOT_FOUND', 'College settings not found.');
    res.json({ campus: rows[0] });
  });

  router.get('/routes', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const includeDisabled = req.user?.role === 'admin';
    const routes = await withTransaction(db, (c) =>
      listRoutes(c, { includeDisabled, driverId: req.user?.role === 'driver' ? req.user.id : undefined })
    );
    res.json({ routes });
  });

  router.get('/routes/:id', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const route = await withTransaction(db, (c) =>
      getRoute(c, id, req.user?.role === 'admin', req.user?.role === 'driver' ? req.user.id : undefined)
    );
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  router.get('/routes/:id/live', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const user = req.user!;
    if (user.role === 'driver') {
      const buses = await driverRouteSnapshot(db, id, user.id, config.thresholds);
      if (!buses) throw fail(404, 'NOT_FOUND', 'Route not found.');
      res.json({ buses, serverTime: new Date().toISOString() });
      return;
    }
    const isAdmin = user.role === 'admin';
    const buses = await withTransaction(db, async (c) => {
      const route = await getRoute(c, id, isAdmin);
      if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
      // Students get the same availability rule as the fleet list: a bus without a current assignment is not shown.
      return isAdmin
        ? routeSnapshot(c, id, config.thresholds)
        : studentRouteSnapshot(c, id, config.thresholds);
    });
    if (!isAdmin && buses.some((bus) => bus.source === 'production' && bus.tripActive)) {
      if (deps.activity) void deps.activity(req, 'live_route_requested'); else void observeMeaningfulActivity(pool, config, user, 'live_route_requested');
    }
    res.json({ buses, serverTime: new Date().toISOString() });
  });

  router.get('/buses', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const rows = await studentFleetRows(db);
    const now = Date.now();
    res.json({ buses: rows.map((row) => toBusLive(row, now, config.thresholds)), serverTime: new Date(now).toISOString() });
  });

  router.get('/scheduled-trips', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT t.id, t.schedule_id AS "scheduleId", t.status, t.bus_id AS "busId", t.route_id AS "routeId",
              t.service_date::text AS "serviceDate"
       FROM trips t JOIN routes r ON r.id = t.route_id
       WHERE r.status = 'active' AND t.source = 'production' AND t.schedule_id IS NOT NULL
         AND t.service_date = (now() AT TIME ZONE 'Asia/Kolkata')::date
       ORDER BY t.id DESC LIMIT 250`
    );
    res.json({ trips: rows });
  });

  router.get('/saved-routes', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query<{ route_id: number }>(
      'SELECT route_id FROM saved_routes WHERE user_id = $1 ORDER BY created_at DESC', [req.user!.id]
    );
    res.json({ routeIds: rows.map((row) => row.route_id) });
  });

  router.put('/saved-routes/:id', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    try {
      const result = await db.query(
        "INSERT INTO saved_routes (user_id, route_id) SELECT $1, id FROM routes WHERE id = $2 AND status = 'active'",
        [req.user!.id, id]
      );
      if (!result.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (deps.activity) void deps.activity(req, 'route_saved'); else void observeMeaningfulActivity(pool, config, req.user!, 'route_saved');
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
    }
    res.sendStatus(204);
  });

  router.delete('/saved-routes/:id', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    await db.query('DELETE FROM saved_routes WHERE user_id = $1 AND route_id = $2', [req.user!.id, idParam(req.params.id)]);
    res.sendStatus(204);
  });

  router.get('/boarding-preference', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT p.route_id AS "routeId", p.stop_id AS "stopId"
       FROM boarding_preferences p JOIN routes r ON r.id = p.route_id
       WHERE p.user_id = $1 AND r.status = 'active'`, [req.user!.id]
    );
    res.json({ preference: rows[0] ?? null });
  });

  router.put('/boarding-preference', requireAuth('student'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
    const { routeId, stopId } = parseBody(z.strictObject({ routeId: id, stopId: id.nullable() }), req.body);
    await withTransaction(db, async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      const route = await client.query("SELECT id FROM routes WHERE id = $1 AND status = 'active' FOR SHARE", [routeId]);
      if (!route.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (stopId !== null) {
        const stop = await client.query('SELECT id FROM stops WHERE id = $1 AND route_id = $2', [stopId, routeId]);
        if (!stop.rowCount) throw fail(404, 'NOT_FOUND', 'Boarding stop not found.');
      }
      await client.query('DELETE FROM boarding_preferences WHERE user_id = $1', [user.id]);
      await client.query('INSERT INTO boarding_preferences (user_id, route_id, stop_id) VALUES ($1, $2, $3)', [user.id, routeId, stopId]);
    });
    res.sendStatus(204);
  });

  router.delete('/boarding-preference', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    await withTransaction(db, async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user!.id]);
      await client.query('DELETE FROM boarding_preferences WHERE user_id = $1', [req.user!.id]);
    });
    res.sendStatus(204);
  });

  router.get('/announcements', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT id, title, body, severity, created_at AS "createdAt"
         FROM announcements
        WHERE published AND archived_at IS NULL AND (expires_at IS NULL OR expires_at > now())
        ORDER BY created_at DESC LIMIT 50`
    );
    res.json({ items: rows });
  });

  router.get('/announcement-reads', requireAuth('student', 'driver'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const { rows } = await db.query<{ announcement_id: number }>(
      `SELECT ar.announcement_id FROM announcement_reads ar JOIN announcements a ON a.id = ar.announcement_id
       WHERE ar.user_id = $1 AND a.published AND a.archived_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())`, [user.id]
    );
    res.json({ ids: rows.map((row) => row.announcement_id) });
  });

  router.put('/announcement-reads', requireAuth('student', 'driver'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const { ids } = parseBody(z.strictObject({ ids: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(50) }), req.body);
    await withTransaction(db, async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      await client.query(
        `INSERT INTO announcement_reads (user_id, announcement_id)
         SELECT $1, a.id FROM announcements a WHERE a.id = ANY($2::bigint[]) AND a.published AND a.archived_at IS NULL
           AND (a.expires_at IS NULL OR a.expires_at > now())
           AND NOT EXISTS (SELECT 1 FROM announcement_reads ar WHERE ar.user_id = $1 AND ar.announcement_id = a.id)`,
        [user.id, ids]
      );
    });
    res.sendStatus(204);
  });

  return router;
}
