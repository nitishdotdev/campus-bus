import { Router } from 'express';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail, idParam } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { getRoute, listRoutes } from '../services/catalog.js';
import { driverRouteSnapshot, routeSnapshot } from '../services/live.js';

export function publicRouter(deps: { db: Db; config: Config }): Router {
  const { db, config } = deps;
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
    const includeDisabled = req.user?.role === 'admin';
    res.json({ routes: await listRoutes(db, { includeDisabled }) });
  });

  router.get('/routes/:id', requireAuth(), async (req, res) => {
    const route = await getRoute(db, idParam(req.params.id), req.user?.role === 'admin');
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  router.get('/routes/:id/live', requireAuth(), async (req, res) => {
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

  router.get('/announcements', requireAuth(), async (_req, res) => {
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
