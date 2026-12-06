import { Router } from 'express';
import type { Config } from '../config.js';
import { collegeDb, type Db } from '../db.js';
import { fail, idParam } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { getRoute, listRoutes } from '../services/catalog.js';
import { driverRouteSnapshot, routeSnapshot } from '../services/live.js';

export function publicRouter(deps: { db: Db; config: Config }): Router {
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

  router.get('/routes', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const includeDisabled = req.user?.role === 'admin';
    res.json({ routes: await listRoutes(db, { includeDisabled, driverId: req.user?.role === 'driver' ? req.user.id : undefined }) });
  });

  router.get('/routes/:id', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const route = await getRoute(db, idParam(req.params.id), req.user?.role === 'admin', req.user?.role === 'driver' ? req.user.id : undefined);
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  router.get('/routes/:id/live', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const user = req.user!;
    if (user.role === 'driver') {
      const buses = await driverRouteSnapshot(db, id, user.id);
      if (!buses) throw fail(404, 'NOT_FOUND', 'Route not found.');
      res.json({ buses, serverTime: new Date().toISOString() });
      return;
    }
    const route = await getRoute(db, id, req.user?.role === 'admin');
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ buses: await routeSnapshot(db, id), serverTime: new Date().toISOString() });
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

  router.get('/announcements', requireAuth(), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT id, title, body, severity, created_at AS "createdAt"
         FROM announcements
        WHERE published AND (expires_at IS NULL OR expires_at > now())
        ORDER BY created_at DESC LIMIT 50`
    );
    res.json({ items: rows });
  });

  return router;
}
