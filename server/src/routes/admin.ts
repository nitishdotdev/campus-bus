import { Router } from 'express';
import { z } from 'zod';
import { ACCOUNT_STATUSES } from '@campusbus/shared';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { withTransaction } from '../db.js';
import type { LiveHub } from '../realtime/hub.js';
import { audit } from '../lib/audit.js';
import { fail, idParam, page, pagination, parseBody, trimmed } from '../lib/http.js';
import { generateTemporaryPassword, hashPassword, PASSWORD_MAX, PASSWORD_MIN } from '../lib/passwords.js';
import { revokeAllUserSessions, revokeUserSessions } from '../lib/sessions.js';
import { requireAuth } from '../middleware/auth.js';
import { countRoutes, getRoute, listRoutes } from '../services/catalog.js';
import { fleetRows, getBusLive, toBusLive } from '../services/live.js';

const idSchema = z.number().int().positive();
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour, Asia/Kolkata)');

const schemas = {
  createDriver: z.strictObject({
    email,
    fullName: trimmed(1, 120),
    password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX)
  }),
  userPatch: z.strictObject({ status: z.enum(ACCOUNT_STATUSES) }),
  busCreate: z.strictObject({ code: trimmed(1, 30), capacity: z.number().int().min(1).max(200) }),
  busPatch: z
    .strictObject({
      code: trimmed(1, 30).optional(),
      capacity: z.number().int().min(1).max(200).optional(),
      status: z.enum(ACCOUNT_STATUSES).optional()
    })
    .refine((v) => Object.keys(v).length > 0, 'Nothing to update'),
  routeCreate: z.strictObject({ code: trimmed(1, 30), name: trimmed(1, 120) }),
  routePatch: z
    .strictObject({ name: trimmed(1, 120).optional(), status: z.enum(ACCOUNT_STATUSES).optional() })
    .refine((v) => Object.keys(v).length > 0, 'Nothing to update'),
  stopsReplace: z.strictObject({
    stops: z
      .array(
        z.strictObject({
          position: z.number().int().min(0).max(199),
          name: trimmed(1, 120),
          lat: z.number().min(-90).max(90),
          lng: z.number().min(-180).max(180)
        })
      )
      .min(2)
      .max(200)
  }),
  schedulesReplace: z.strictObject({
    schedules: z
      .array(
        z.strictObject({
          departureTime: clock,
          days: z.array(z.number().int().min(1).max(7)).min(1).max(7)
        })
      )
      .max(50)
  }),
  assignmentCreate: z.strictObject({ driverId: idSchema, busId: idSchema, routeId: idSchema }),
  assignmentPatch: z.strictObject({ active: z.literal(false) }),
  announcementCreate: z.strictObject({
    title: trimmed(1, 120),
    body: trimmed(1, 2000),
    severity: z.enum(['info', 'alert']).default('info'),
    expiresAt: z.iso.datetime().nullable().optional()
  }),
  announcementPatch: z.strictObject({ published: z.boolean() }),
  incidentPatch: z.strictObject({ status: z.literal('resolved') }),
};

export function adminRouter(deps: { db: Db; config: Config; hub: LiveHub }): Router {
  const { db, hub } = deps;
  const router = Router();
  router.use(requireAuth('admin'));
  const actor = (req: { user?: { id: number } }) => req.user!.id;

  // ---- Fleet overview ----------------------------------------------------
  router.get('/fleet', async (_req, res) => {
    const rows = await fleetRows(db);
    const now = Date.now();
    const openIncidents = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM incidents WHERE status = 'open'");
    res.json({
      buses: rows.map((r) => ({
        ...toBusLive(r, now),
        busStatus: r.bus_status,
        capacity: r.capacity,
        driverName: r.driver_name
      })),
      openIncidents: openIncidents.rows[0]?.n ?? 0,
      activeTrips: rows.filter((r) => r.trip_active).length,
      serverTime: new Date(now).toISOString()
    });
  });

  // ---- Dashboard counts ----------------------------------------------------
  // "Total" counts every record of that type, including disabled ones, so the
  // numbers match the management pages. Active trips counts trips still open.
  router.get('/stats', async (_req, res) => {
    const { rows } = await db.query<{ buses: number; routes: number; drivers: number; users: number; active_trips: number }>(
      `SELECT (SELECT count(*)::int FROM buses)                          AS buses,
              (SELECT count(*)::int FROM routes)                         AS routes,
              (SELECT count(*)::int FROM users WHERE role = 'driver')    AS drivers,
              (SELECT count(*)::int FROM users)                          AS users,
              (SELECT count(*)::int FROM trips WHERE status = 'active')  AS active_trips`
    );
    const counts = rows[0]!;
    res.json({
      buses: counts.buses,
      activeTrips: counts.active_trips,
      routes: counts.routes,
      drivers: counts.drivers,
      users: counts.users,
      serverTime: new Date().toISOString()
    });
  });

  // ---- Users ----------------------------------------------------------------
  router.get('/users', async (req, res) => {
    const { limit, offset } = pagination(req.query, 100);
    const role = typeof req.query.role === 'string' ? req.query.role : null;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const { rows } = await db.query(
      `SELECT id, email, full_name AS "fullName", role, status, created_at AS "createdAt", count(*) OVER() AS total
         FROM users
        WHERE ($1::text IS NULL OR role = $1) AND ($2::text IS NULL OR status = $2)
        ORDER BY role, full_name, id LIMIT $3 OFFSET $4`,
      [role, status, limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/drivers', async (req, res) => {
    const body = parseBody(schemas.createDriver, req.body);
    const passwordHash = await hashPassword(body.password);
    const created = await db
      .query<{ id: number; email: string; fullName: string; role: string; status: string }>(
        `INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, $2, 'driver', $3)
         RETURNING id, email, full_name AS "fullName", role, status`,
        [body.email, body.fullName, passwordHash]
      )
      .catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
        throw err;
      });
    await audit(db, actor(req), 'driver.created', 'user', created.rows[0]!.id, { email: body.email });
    res.status(201).json({ user: created.rows[0] });
  });

  router.patch('/users/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.userPatch, req.body);
    if (id === actor(req) && body.status === 'disabled') {
      throw fail(422, 'CANNOT_DISABLE_SELF', 'You cannot disable your own account.');
    }
    const affectedBusIds: number[] = [];
    const updated = await withTransaction(db, async (c) => {
      const u = await c.query<{ id: number; email: string; full_name: string; role: string; status: string }>(
        `UPDATE users SET status = $2, updated_at = now() WHERE id = $1
         RETURNING id, email, full_name, role, status`,
        [id, body.status]
      );
      if (!u.rows[0]) throw fail(404, 'NOT_FOUND', 'User not found.');
      if (body.status === 'disabled') {
        await revokeUserSessions(c, id);
        // Safely wind down operations: end any active trip and assignment for this user.
        const trips = await c.query<{ id: number; bus_id: number }>(
          "UPDATE trips SET status = 'ended', ended_at = now() WHERE driver_id = $1 AND status = 'active' RETURNING id, bus_id",
          [id]
        );
        for (const t of trips.rows) {
          await c.query(
            'UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now() WHERE bus_id = $1 AND trip_id = $2',
            [t.bus_id, t.id]
          );
          affectedBusIds.push(t.bus_id);
        }
        await c.query(
          'UPDATE assignments SET active = false, ended_at = now() WHERE driver_id = $1 AND active',
          [id]
        );
      }
      return u.rows[0]!;
    });
    if (body.status === 'disabled') hub.disconnectUser(id);
    for (const busId of affectedBusIds) {
      const live = await getBusLive(db, busId);
      if (live) hub.publishBus(live);
    }
    await audit(db, actor(req), `user.${body.status}`, 'user', id, { role: updated.role });
    res.json({ user: { id: updated.id, email: updated.email, fullName: updated.full_name, role: updated.role, status: updated.status } });
  });

  /**
   * Administrator-managed recovery. Issues a one-time temporary password for a student or
   * driver, forces a change at next sign-in, and revokes every session for the account.
   * Administrator accounts cannot be reset here, and an administrator cannot reset
   * themselves, so no account can use this path to gain a role it does not hold.
   */
  router.post('/users/:id/temporary-password', async (req, res) => {
    const id = idParam(req.params.id);
    if (id === actor(req)) {
      throw fail(422, 'CANNOT_RESET_SELF', 'Use the change-password page for your own account.');
    }
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const target = await withTransaction(db, async (c) => {
      const t = await c.query<{ id: number; role: string; full_name: string }>(
        'SELECT id, role, full_name FROM users WHERE id = $1 FOR UPDATE',
        [id]
      );
      const row = t.rows[0];
      if (!row) throw fail(404, 'NOT_FOUND', 'User not found.');
      if (row.role === 'admin') {
        throw fail(403, 'RESET_NOT_ALLOWED', 'Administrator passwords cannot be reset here. Follow the administrator recovery steps in docs/DEPLOYMENT.md.');
      }
      await c.query(
        'UPDATE users SET password_hash = $2, must_change_password = true, password_changed_at = NULL, updated_at = now() WHERE id = $1',
        [id, passwordHash]
      );
      const revoked = await revokeAllUserSessions(c, id);
      // The audit entry records who, what and how many sessions; never the password.
      await audit(c, actor(req), 'user.temporary_password_issued', 'user', id, { role: row.role, revokedSessions: revoked });
      return row;
    });
    hub.disconnectUser(id);
    res.json({ user: { id: target.id, fullName: target.full_name, role: target.role }, temporaryPassword, mustChangePassword: true });
  });

  // ---- Buses ------------------------------------------------------------
  router.get('/buses', async (req, res) => {
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT b.id, b.code, b.capacity, b.status,
              (SELECT u.full_name FROM assignments a JOIN users u ON u.id = a.driver_id WHERE a.bus_id = b.id AND a.active) AS "driverName",
              (SELECT r.code FROM assignments a JOIN routes r ON r.id = a.route_id WHERE a.bus_id = b.id AND a.active) AS "routeCode",
              count(*) OVER() AS total
         FROM buses b ORDER BY b.code, b.id LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/buses', async (req, res) => {
    const body = parseBody(schemas.busCreate, req.body);
    const bus = await withTransaction(db, async (c) => {
      const inserted = await c.query<{ id: number; code: string; capacity: number; status: string }>(
        `INSERT INTO buses (code, capacity) VALUES ($1, $2) RETURNING id, code, capacity, status`,
        [body.code, body.capacity]
      ).catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'A bus with this code already exists.');
        throw err;
      });
      await c.query('INSERT INTO bus_live (bus_id) VALUES ($1)', [inserted.rows[0]!.id]);
      return inserted.rows[0]!;
    });
    await audit(db, actor(req), 'bus.created', 'bus', bus.id, { code: bus.code });
    res.status(201).json({ bus });
  });

  router.patch('/buses/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.busPatch, req.body);
    const bus = await withTransaction(db, async (c) => {
      const current = await c.query<{ id: number }>('SELECT id FROM buses WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) throw fail(404, 'NOT_FOUND', 'Bus not found.');
      if (body.status === 'disabled') {
        const live = await c.query('SELECT 1 FROM trips WHERE bus_id = $1 AND status = \'active\'', [id]);
        if (live.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the active trip before disabling this bus.');
        await c.query('UPDATE assignments SET active = false, ended_at = now() WHERE bus_id = $1 AND active', [id]);
      }
      const updated = await c.query(
        `UPDATE buses SET code = COALESCE($2, code), capacity = COALESCE($3, capacity),
                status = COALESCE($4, status), updated_at = now()
          WHERE id = $1 RETURNING id, code, capacity, status`,
        [id, body.code ?? null, body.capacity ?? null, body.status ?? null]
      ).catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'A bus with this code already exists.');
        throw err;
      });
      return updated.rows[0];
    });
    await audit(db, actor(req), 'bus.updated', 'bus', id, { changes: Object.keys(body) });
    res.json({ bus });
  });

  // ---- Routes, stops and schedules ------------------------------------
  router.get('/routes', async (req, res) => {
    const { limit, offset } = pagination(req.query, 100);
    const [routes, total] = await Promise.all([
      listRoutes(db, { includeDisabled: true, limit, offset }),
      countRoutes(db, true)
    ]);
    res.json({ routes, total, limit, offset });
  });

  router.post('/routes', async (req, res) => {
    const body = parseBody(schemas.routeCreate, req.body);
    const { rows } = await db.query<{ id: number }>(
      'INSERT INTO routes (code, name) VALUES ($1, $2) RETURNING id',
      [body.code, body.name]
    ).catch((err: { code?: string }) => {
      if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'A route with this code already exists.');
      throw err;
    });
    await audit(db, actor(req), 'route.created', 'route', rows[0]!.id, { code: body.code });
    res.status(201).json({ route: await getRoute(db, rows[0]!.id, true) });
  });

  router.get('/routes/:id', async (req, res) => {
    const route = await getRoute(db, idParam(req.params.id), true);
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  router.patch('/routes/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.routePatch, req.body);
    await withTransaction(db, async (c) => {
      const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (body.status === 'disabled') {
        const live = await c.query("SELECT 1 FROM trips WHERE route_id = $1 AND status = 'active'", [id]);
        if (live.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the active trip on this route before disabling it.');
        await c.query('UPDATE assignments SET active = false, ended_at = now() WHERE route_id = $1 AND active', [id]);
      }
      await c.query(
        'UPDATE routes SET name = COALESCE($2, name), status = COALESCE($3, status), updated_at = now() WHERE id = $1',
        [id, body.name ?? null, body.status ?? null]
      );
    });
    await audit(db, actor(req), 'route.updated', 'route', id, { changes: Object.keys(body) });
    res.json({ route: await getRoute(db, id, true) });
  });

  router.put('/routes/:id/stops', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.stopsReplace, req.body);
    const positions = body.stops.map((s) => s.position).sort((a, b) => a - b);
    const contiguous = positions.every((p, i) => p === i);
    if (!contiguous) {
      throw fail(400, 'INVALID_STOP_ORDER', 'Stop positions must be unique and run 0, 1, 2, ... without gaps.');
    }
    await withTransaction(db, async (c) => {
      const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      const live = await c.query("SELECT 1 FROM trips WHERE route_id = $1 AND status = 'active'", [id]);
      if (live.rowCount) throw fail(409, 'ROUTE_IN_SERVICE', 'Stops cannot change while a trip is active on this route.');
      await c.query('DELETE FROM stops WHERE route_id = $1', [id]);
      for (const s of [...body.stops].sort((a, b) => a.position - b.position)) {
        await c.query(
          'INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, $5)',
          [id, s.position, s.name, s.lat, s.lng]
        );
      }
    });
    await audit(db, actor(req), 'route.stops_replaced', 'route', id, { stopCount: body.stops.length });
    res.json({ route: await getRoute(db, id, true) });
  });

  router.put('/routes/:id/schedules', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.schedulesReplace, req.body);
    const times = body.schedules.map((s) => s.departureTime);
    if (new Set(times).size !== times.length) {
      throw fail(400, 'DUPLICATE_DEPARTURE', 'Each departure time may appear only once per route.');
    }
    await withTransaction(db, async (c) => {
      const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      await c.query('DELETE FROM schedules WHERE route_id = $1', [id]);
      for (const s of body.schedules) {
        const days = [...new Set(s.days)].sort((a, b) => a - b);
        await c.query('INSERT INTO schedules (route_id, departure_time, days) VALUES ($1, $2, $3)', [id, s.departureTime, days]);
      }
    });
    await audit(db, actor(req), 'route.schedules_replaced', 'route', id, { count: body.schedules.length });
    res.json({ route: await getRoute(db, id, true) });
  });

  // ---- Assignments ------------------------------------------------------
  router.get('/assignments', async (req, res) => {
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT a.id, a.active, a.created_at AS "createdAt", a.ended_at AS "endedAt",
              u.id AS "driverId", u.full_name AS "driverName", b.id AS "busId", b.code AS "busCode",
              r.id AS "routeId", r.code AS "routeCode", count(*) OVER() AS total
         FROM assignments a JOIN users u ON u.id = a.driver_id JOIN buses b ON b.id = a.bus_id JOIN routes r ON r.id = a.route_id
        ORDER BY a.active DESC, a.created_at DESC, a.id DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/assignments', async (req, res) => {
    const body = parseBody(schemas.assignmentCreate, req.body);
    const created = await withTransaction(db, async (c) => {
      const driver = await c.query<{ role: string; status: string }>('SELECT role, status FROM users WHERE id = $1', [body.driverId]);
      if (driver.rows[0]?.role !== 'driver') throw fail(422, 'INVALID_DRIVER', 'Selected user is not a driver.');
      if (driver.rows[0].status !== 'active') throw fail(409, 'DRIVER_DISABLED', 'Selected driver is disabled.');
      const bus = await c.query<{ status: string }>('SELECT status FROM buses WHERE id = $1', [body.busId]);
      if (!bus.rows[0]) throw fail(404, 'NOT_FOUND', 'Bus not found.');
      if (bus.rows[0].status !== 'active') throw fail(409, 'BUS_DISABLED', 'Selected bus is disabled.');
      const route = await c.query<{ status: string }>('SELECT status FROM routes WHERE id = $1', [body.routeId]);
      if (!route.rows[0]) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (route.rows[0].status !== 'active') throw fail(409, 'ROUTE_DISABLED', 'Selected route is disabled.');
      const busTrip = await c.query('SELECT 1 FROM trips WHERE bus_id = $1 AND status = \'active\'', [body.busId]);
      if (busTrip.rowCount) throw fail(409, 'BUS_TRIP_ACTIVE', 'This bus is on an active trip.');
      const inserted = await c.query<{ id: number }>(
        'INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3) RETURNING id',
        [body.driverId, body.busId, body.routeId]
      );
      await c.query('UPDATE bus_live SET route_id = $2 WHERE bus_id = $1 AND NOT trip_active', [body.busId, body.routeId]);
      return inserted.rows[0]!;
    });
    await audit(db, actor(req), 'assignment.created', 'assignment', created.id, body);
    res.status(201).json({ assignmentId: created.id });
  });

  router.patch('/assignments/:id', async (req, res) => {
    const id = idParam(req.params.id);
    parseBody(schemas.assignmentPatch, req.body);
    await withTransaction(db, async (c) => {
      const a = await c.query<{ bus_id: number; active: boolean }>('SELECT bus_id, active FROM assignments WHERE id = $1 FOR UPDATE', [id]);
      if (!a.rows[0]) throw fail(404, 'NOT_FOUND', 'Assignment not found.');
      const trip = await c.query("SELECT 1 FROM trips WHERE assignment_id = $1 AND status = 'active'", [id]);
      if (trip.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the active trip before ending this assignment.');
      await c.query('UPDATE assignments SET active = false, ended_at = COALESCE(ended_at, now()) WHERE id = $1', [id]);
    });
    await audit(db, actor(req), 'assignment.ended', 'assignment', id, {});
    res.json({ ok: true });
  });

  // ---- Trips and incidents ----------------------------------------------
  router.get('/trips', async (req, res) => {
    const status = req.query.status === 'ended' ? 'ended' : 'active';
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT t.id, t.status, t.source, t.started_at AS "startedAt", t.ended_at AS "endedAt",
              t.next_stop_index AS "nextStopIndex", t.last_seq AS "lastSeq",
              b.code AS "busCode", r.code AS "routeCode", u.full_name AS "driverName", count(*) OVER() AS total
         FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id JOIN users u ON u.id = t.driver_id
        WHERE t.status = $1 ORDER BY t.started_at DESC, t.id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.get('/incidents', async (req, res) => {
    const status = req.query.status === 'resolved' ? 'resolved' : 'open';
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT i.id, i.type, i.status, i.note, i.created_at AS "createdAt", i.resolved_at AS "resolvedAt",
              b.code AS "busCode", u.full_name AS "reportedBy", i.trip_id AS "tripId", count(*) OVER() AS total
         FROM incidents i JOIN buses b ON b.id = i.bus_id JOIN users u ON u.id = i.reported_by
        WHERE i.status = $1 ORDER BY i.created_at DESC, i.id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.patch('/incidents/:id', async (req, res) => {
    const id = idParam(req.params.id);
    parseBody(schemas.incidentPatch, req.body);
    const { rows } = await db.query(
      `UPDATE incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, now()), resolved_by = COALESCE(resolved_by, $2)
        WHERE id = $1 RETURNING id, status, resolved_at AS "resolvedAt"`,
      [id, actor(req)]
    );
    if (!rows[0]) throw fail(404, 'NOT_FOUND', 'Incident not found.');
    await audit(db, actor(req), 'incident.resolved', 'incident', id, {});
    res.json({ incident: rows[0] });
  });

  // ---- Announcements ----------------------------------------------------
  router.get('/announcements', async (req, res) => {
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT id, title, body, severity, published, expires_at AS "expiresAt", created_at AS "createdAt",
              count(*) OVER() AS total
         FROM announcements ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/announcements', async (req, res) => {
    const body = parseBody(schemas.announcementCreate, req.body);
    const { rows } = await db.query(
      `INSERT INTO announcements (title, body, severity, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, title, body, severity, published, expires_at AS "expiresAt"`,
      [body.title, body.body, body.severity, body.expiresAt ?? null, actor(req)]
    );
    await audit(db, actor(req), 'announcement.created', 'announcement', rows[0]!.id, { severity: body.severity });
    res.status(201).json({ announcement: rows[0] });
  });

  router.patch('/announcements/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(schemas.announcementPatch, req.body);
    const { rows } = await db.query('UPDATE announcements SET published = $2 WHERE id = $1 RETURNING id, published', [id, body.published]);
    if (!rows[0]) throw fail(404, 'NOT_FOUND', 'Announcement not found.');
    await audit(db, actor(req), 'announcement.updated', 'announcement', id, { published: body.published });
    res.json({ announcement: rows[0] });
  });

  // ---- Audit ---------------------------------------------------------------
  router.get('/audit', async (req, res) => {
    const { limit, offset } = pagination(req.query, 200);
    const { rows } = await db.query(
      `SELECT e.id, e.action, e.entity, e.entity_id AS "entityId", e.meta, e.created_at AS "createdAt",
              u.full_name AS "actorName", count(*) OVER() AS total
         FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id
        ORDER BY e.created_at DESC, e.id DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  return router;
}

