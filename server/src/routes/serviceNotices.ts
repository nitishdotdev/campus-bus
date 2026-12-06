import { Router } from 'express';
import { z } from 'zod';
import { collegeDb, withTransaction, type Db } from '../db.js';
import { fail, idParam, parseBody } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { requireAuth } from '../middleware/auth.js';

export function serviceNoticesRouter(pool: Db): Router {
  const router = Router();
  router.get('/service-notices', requireAuth(), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const { rows } = await db.query(
      `SELECT n.id, n.route_id AS "routeId", n.schedule_id AS "scheduleId", n.service_date::text AS "serviceDate",
              n.status, n.note, r.name AS "routeName"
       FROM service_notices n JOIN routes r ON r.id = n.route_id
       WHERE r.status = 'active' AND n.service_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date
         AND n.service_date < (now() AT TIME ZONE 'Asia/Kolkata')::date + 14
         AND ($1::bigint IS NULL OR EXISTS (
           SELECT 1 FROM assignments a WHERE a.route_id = n.route_id AND a.active AND a.driver_id = $1
         ))
       ORDER BY n.service_date, n.id LIMIT 250`, [user.role === 'driver' ? user.id : null]
    );
    res.json({ notices: rows });
  });

  router.put('/admin/routes/:id/service-notice', requireAuth('admin'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const routeId = idParam(req.params.id);
    const body = parseBody(z.strictObject({
      scheduleId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      date: z.iso.date(),
      status: z.enum(['delayed', 'cancelled', 'clear']),
      note: z.string().trim().min(1).max(300).optional()
    }), req.body);
    if (body.status !== 'clear' && !body.note) throw fail(400, 'NOTICE_REQUIRED', 'Give students a reason for this service notice.');
    await withTransaction(db, async (client) => {
      const route = await client.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [routeId]);
      if (!route.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      const schedule = await client.query(
        'SELECT id FROM schedules WHERE id = $1 AND route_id = $2 AND extract(isodow FROM $3::date)::smallint = ANY(days)',
        [body.scheduleId, routeId, body.date]
      );
      if (!schedule.rowCount) throw fail(404, 'NOT_FOUND', 'No departure on this date was found.');
      if (body.status === 'cancelled') {
        const trip = await client.query('SELECT 1 FROM trips WHERE schedule_id = $1 AND service_date = $2', [body.scheduleId, body.date]);
        if (trip.rowCount) throw fail(409, 'TRIP_STARTED', 'A trip has already been recorded for this departure.');
      }
      await client.query('DELETE FROM service_notices WHERE schedule_id = $1 AND service_date = $2', [body.scheduleId, body.date]);
      if (body.status !== 'clear') {
        await client.query('INSERT INTO service_notices (route_id, schedule_id, service_date, status, note) VALUES ($1, $2, $3, $4, $5)',
          [routeId, body.scheduleId, body.date, body.status, body.note]);
      }
      await audit(client, user.id, 'route.service_notice', 'route', routeId, {
        scheduleId: body.scheduleId, date: body.date, status: body.status
      });
    });
    res.sendStatus(204);
  });

  return router;
}
