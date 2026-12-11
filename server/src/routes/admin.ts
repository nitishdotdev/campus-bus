import { Router } from 'express';
import { z } from 'zod';
import { ACCOUNT_STATUSES, INCIDENT_TYPES } from '@campusbus/shared';
import type { Config } from '../config.js';
import { type Db } from '../db.js';
import { collegeDb, withTransaction } from '../db.js';
import type { LiveHub } from '../realtime/hub.js';
import { audit } from '../lib/audit.js';
import { fail, idParam, page, pagination, parseBody, trimmed } from '../lib/http.js';
import { generateTemporaryPassword, hashPassword, PASSWORD_MAX, PASSWORD_MIN } from '../lib/passwords.js';
import { randomToken, sha256, revokeAllUserSessions, revokeUserSessions } from '../lib/sessions.js';
import { requireAuth } from '../middleware/auth.js';
import { countRoutes, getRoute, listRoutes } from '../services/catalog.js';
import { recordDriverNotification } from '../services/driverNotifications.js';
import { clearLiveAssignments } from '../services/liveAssignment.js';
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
  busCreate: z.strictObject({ code: trimmed(1, 30), capacity: z.number().int().min(1).max(200), registrationNumber: trimmed(1, 32).optional() }),
  busPatch: z
    .strictObject({
      code: trimmed(1, 30).optional(),
      capacity: z.number().int().min(1).max(200).optional(),
      registrationNumber: trimmed(1, 32).nullable().optional(),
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
          arrivalTime: clock.nullable().optional(),
          direction: trimmed(1, 60).nullable().optional(),
          days: z.array(z.number().int().min(1).max(7)).min(1).max(7)
        })
      )
      .max(50)
  }),
  assignmentCreate: z.strictObject({ driverId: idSchema, busId: idSchema, routeId: idSchema, replacesAssignmentId: idSchema.optional() }),
  assignmentPatch: z.strictObject({ active: z.literal(false) }),
  announcementCreate: z.strictObject({
    title: trimmed(1, 120),
    body: trimmed(1, 2000),
    severity: z.enum(['info', 'alert']).default('info'),
    expiresAt: z.iso.datetime().nullable().optional()
  }),
  announcementPatch: z.strictObject({ published: z.boolean() }),
  incidentPatch: z.strictObject({ status: z.literal('resolved') }),
  reportsQuery: z.strictObject({ days: z.coerce.number().int().min(1).max(90).default(30) }),
  // Not strict: the users list also receives role, status, limit and offset from the same query string.
  userSearchQuery: z.object({
    q: z.string().trim().max(100).optional().transform((v) => (v ? v : null))
  }),
};

export function adminRouter(deps: { db: Db; config: Config; hub: LiveHub }): Router {
  const { db: pool, hub, config } = deps;
  const router = Router();
  router.use(requireAuth('admin'));
  const actor = (req: { user?: { id: number } }) => req.user!.id;

  // Assignment, status and route changes alter what the fleet shows (driver name, route,
  // enabled state) but do not touch telemetry. Publish the new state so open admin, route
  // and driver views update without a reload.
  // previousRouteId is the route the bus was live on before this change. Its subscribers get a scoped removal.
  async function publishBuses(
    collegeId: number,
    changed: { busId: number; driverId?: number | null; previousRouteId?: number | null }[]
  ): Promise<void> {
    if (changed.length === 0) return;
    const db = collegeDb(pool, collegeId);
    for (const { busId, driverId, previousRouteId } of changed) {
      const live = await getBusLive(db, busId);
      if (live) hub.publishBus(live, collegeId, driverId ?? undefined, previousRouteId ?? null);
    }
    // Students refetch their fleet from this signal, so they do not depend only on polling.
    hub.invalidateStudentFleet(collegeId);
  }

  router.patch('/campus', async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const body = parseBody(z.strictObject({
      name: trimmed(1, 120),
      transportEmail: z.string().trim().toLowerCase().max(254).pipe(z.email()).nullable(),
      chatRetentionDays: z.number().int().min(1).max(90)
    }), req.body);
    await withTransaction(db, async (client) => {
      await client.query('UPDATE colleges SET name = $2, transport_email = $3, chat_retention_days = $4 WHERE id = $1',
        [user.collegeId, body.name, body.transportEmail, body.chatRetentionDays]);
      await audit(client, user.id, 'college.settings_updated', 'college', user.collegeId);
    });
    res.sendStatus(204);
  });

  // ---- Fleet overview ----------------------------------------------------
  router.get('/fleet', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
  router.get('/stats', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query<{ buses: number; active_buses: number; routes: number; drivers: number; assigned_drivers: number; unassigned_drivers: number; users: number; active_trips: number; open_incidents: number }>(
      `SELECT (SELECT count(*)::int FROM buses)                          AS buses,
              (SELECT count(*)::int FROM buses WHERE status = 'active') AS active_buses,
              (SELECT count(*)::int FROM assignments WHERE active) AS assigned_drivers,
              (SELECT count(*)::int FROM users u WHERE u.role = 'driver' AND u.status = 'active'
                AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.driver_id = u.id AND a.active)) AS unassigned_drivers,
              (SELECT count(*)::int FROM incidents WHERE status = 'open') AS open_incidents,
              (SELECT count(*)::int FROM routes)                         AS routes,
              (SELECT count(*)::int FROM users WHERE role = 'driver')    AS drivers,
              (SELECT count(*)::int FROM users)                          AS users,
              (SELECT count(*)::int FROM trips WHERE status = 'active')  AS active_trips`
    );
    const counts = rows[0]!;
    res.json({
      buses: counts.buses,
      activeBuses: counts.active_buses,
      assignedDrivers: counts.assigned_drivers,
      unassignedDrivers: counts.unassigned_drivers,
      openIncidents: counts.open_incidents,
      activeTrips: counts.active_trips,
      routes: counts.routes,
      drivers: counts.drivers,
      users: counts.users,
      serverTime: new Date().toISOString()
    });
  });

  // ---- Administrator reports -------------------------------------------------
  // Read-only. Every figure is derived from the tables when the request arrives; nothing is cached or stored.
  //
  // Definitions:
  // - Window: the last `days` Asia/Kolkata calendar days, today included. It starts at local midnight of the
  //   first day, so the byDay totals add up to the windowed totals.
  // - Fleet total counts every bus, including disabled ones. gpsAvailabilityPct is the share of active buses
  //   whose bus_live.received_at is within TRACKING_STALE_AFTER_S of now (one decimal); null when no bus is active.
  //   Freshness uses the database clock, the same clock that stamps received_at.
  // - busesWithFixInWindow: bus_live.received_at inside the window. busesOnTripNow: bus_live.trip_active.
  // - Trips: active and ended come from trips.status. startedInWindow and completedInWindow use started_at and
  //   ended_at. averageCompletedMinutes is the mean duration of trips that ended in the window.
  // - byDay: one entry per calendar day, zero-filled, oldest first. "started" counts trips that began that day
  //   and "ended" counts trips that ended that day, both in Asia/Kolkata.
  // - Routes and drivers include disabled records. lastTripStartedAt is the latest trip ever, not limited to
  //   the window. No email address or credential is selected.
  // - Incidents: open and resolved are all-time totals by status. inWindow and byType count incidents created
  //   in the window. byType lists every type from the schema CHECK constraint, zero counts included.
  // - Announcements: published and unpublished are all-time totals; createdInWindow uses created_at.
  // - Telemetry: acceptedSamplesLast24h counts telemetry_samples received in the last 24 hours. Retention cannot
  //   trim that span: TELEMETRY_RETENTION_DAYS is at least 1 and purgeExpired deletes only older rows. retentionDays
  //   is the configured value.
  router.get('/reports', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { days } = parseBody(schemas.reportsQuery, req.query);
    // One clock read for the window boundary, so every query below shares the same start.
    const { rows: [clock] } = await db.query<{ generatedAt: Date; windowStart: Date }>(
      `SELECT now() AS "generatedAt",
              (((now() AT TIME ZONE 'Asia/Kolkata')::date - ($1::int - 1))::timestamp AT TIME ZONE 'Asia/Kolkata') AS "windowStart"`,
      [days]
    );
    const since = clock!.windowStart;
    const [fleet, trips, byDay, routes, drivers, incidents, announcements, telemetry] = await Promise.all([
      db.query<{
        totalBuses: number; activeBuses: number; disabledBuses: number;
        busesWithFixInWindow: number; busesOnTripNow: number; gpsAvailabilityPct: number | null;
      }>(
        `SELECT count(*)::int AS "totalBuses",
                count(*) FILTER (WHERE b.status = 'active')::int AS "activeBuses",
                count(*) FILTER (WHERE b.status = 'disabled')::int AS "disabledBuses",
                count(*) FILTER (WHERE l.received_at >= $1::timestamptz)::int AS "busesWithFixInWindow",
                count(*) FILTER (WHERE l.trip_active)::int AS "busesOnTripNow",
                round((100.0 * count(*) FILTER (WHERE b.status = 'active' AND l.received_at >= now() - ($2::float8 * interval '1 second')))
                      / NULLIF(count(*) FILTER (WHERE b.status = 'active'), 0), 1)::float8 AS "gpsAvailabilityPct"
           FROM buses b LEFT JOIN bus_live l ON l.bus_id = b.id`,
        [since, config.thresholds.staleAfterS]
      ),
      db.query<{
        active: number; ended: number; startedInWindow: number; completedInWindow: number;
        averageCompletedMinutes: number | null;
      }>(
        `SELECT count(*) FILTER (WHERE status = 'active')::int AS "active",
                count(*) FILTER (WHERE status = 'ended')::int AS "ended",
                count(*) FILTER (WHERE started_at >= $1::timestamptz)::int AS "startedInWindow",
                count(*) FILTER (WHERE status = 'ended' AND ended_at >= $1::timestamptz)::int AS "completedInWindow",
                round((avg(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)
                       FILTER (WHERE status = 'ended' AND ended_at >= $1::timestamptz))::numeric, 1)::float8 AS "averageCompletedMinutes"
           FROM trips`,
        [since]
      ),
      db.query<{ day: string; started: number; ended: number }>(
        `WITH days AS (
           SELECT ($1::timestamptz AT TIME ZONE 'Asia/Kolkata')::date + g AS day
             FROM generate_series(0, $2::int - 1) AS g
         ),
         started AS (
           SELECT (started_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*)::int AS n
             FROM trips WHERE started_at >= $1::timestamptz GROUP BY 1
         ),
         ended AS (
           SELECT (ended_at AT TIME ZONE 'Asia/Kolkata')::date AS day, count(*)::int AS n
             FROM trips WHERE status = 'ended' AND ended_at >= $1::timestamptz GROUP BY 1
         )
         SELECT to_char(days.day, 'YYYY-MM-DD') AS day,
                COALESCE(started.n, 0)::int AS started,
                COALESCE(ended.n, 0)::int AS ended
           FROM days
           LEFT JOIN started ON started.day = days.day
           LEFT JOIN ended ON ended.day = days.day
          ORDER BY days.day`,
        [since, days]
      ),
      db.query<{
        routeId: number; routeCode: string; routeName: string; status: string;
        tripsInWindow: number; completedTripsInWindow: number; activeAssignments: number;
      }>(
        `SELECT r.id AS "routeId", r.code AS "routeCode", r.name AS "routeName", r.status,
                COALESCE(t.trips_in_window, 0)::int AS "tripsInWindow",
                COALESCE(t.completed_in_window, 0)::int AS "completedTripsInWindow",
                COALESCE(a.active_assignments, 0)::int AS "activeAssignments"
           FROM routes r
           LEFT JOIN (
             SELECT route_id,
                    count(*) FILTER (WHERE started_at >= $1::timestamptz) AS trips_in_window,
                    count(*) FILTER (WHERE status = 'ended' AND ended_at >= $1::timestamptz) AS completed_in_window
               FROM trips GROUP BY route_id
           ) t ON t.route_id = r.id
           LEFT JOIN (
             SELECT route_id, count(*) AS active_assignments FROM assignments WHERE active GROUP BY route_id
           ) a ON a.route_id = r.id
          ORDER BY r.code, r.id`,
        [since]
      ),
      db.query<{
        driverId: number; fullName: string; status: string; tripsInWindow: number; lastTripStartedAt: Date | null;
      }>(
        `SELECT u.id AS "driverId", u.full_name AS "fullName", u.status,
                COALESCE(t.trips_in_window, 0)::int AS "tripsInWindow",
                t.last_started_at AS "lastTripStartedAt"
           FROM users u
           LEFT JOIN (
             SELECT driver_id,
                    count(*) FILTER (WHERE started_at >= $1::timestamptz) AS trips_in_window,
                    max(started_at) AS last_started_at
               FROM trips GROUP BY driver_id
           ) t ON t.driver_id = u.id
          WHERE u.role = 'driver'
          ORDER BY u.full_name, u.id`,
        [since]
      ),
      db.query<{ type: string; open: number; resolved: number; inWindow: number }>(
        `SELECT type,
                count(*) FILTER (WHERE status = 'open')::int AS "open",
                count(*) FILTER (WHERE status = 'resolved')::int AS "resolved",
                count(*) FILTER (WHERE created_at >= $1::timestamptz)::int AS "inWindow"
           FROM incidents GROUP BY type`,
        [since]
      ),
      db.query<{ published: number; unpublished: number; createdInWindow: number }>(
        `SELECT count(*) FILTER (WHERE published)::int AS "published",
                count(*) FILTER (WHERE NOT published)::int AS "unpublished",
                count(*) FILTER (WHERE created_at >= $1::timestamptz)::int AS "createdInWindow"
           FROM announcements`,
        [since]
      ),
      db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM telemetry_samples WHERE received_at >= now() - interval '24 hours'"
      )
    ]);

    const fleetRow = fleet.rows[0]!;
    const tripRow = trips.rows[0]!;
    const incidentRows = incidents.rows;
    const incidentCountByType = new Map(incidentRows.map((r) => [r.type, r.inWindow]));
    res.json({
      windowDays: days,
      generatedAt: clock!.generatedAt.toISOString(),
      fleet: {
        totalBuses: fleetRow.totalBuses,
        activeBuses: fleetRow.activeBuses,
        disabledBuses: fleetRow.disabledBuses,
        busesWithFixInWindow: fleetRow.busesWithFixInWindow,
        busesOnTripNow: fleetRow.busesOnTripNow,
        gpsAvailabilityPct: fleetRow.gpsAvailabilityPct
      },
      trips: {
        active: tripRow.active,
        ended: tripRow.ended,
        startedInWindow: tripRow.startedInWindow,
        completedInWindow: tripRow.completedInWindow,
        averageCompletedMinutes: tripRow.averageCompletedMinutes,
        byDay: byDay.rows
      },
      routes: routes.rows,
      drivers: drivers.rows.map((d) => ({ ...d, lastTripStartedAt: d.lastTripStartedAt?.toISOString() ?? null })),
      incidents: {
        open: incidentRows.reduce((n, r) => n + r.open, 0),
        resolved: incidentRows.reduce((n, r) => n + r.resolved, 0),
        inWindow: incidentRows.reduce((n, r) => n + r.inWindow, 0),
        byType: INCIDENT_TYPES.map((type) => ({ type, count: incidentCountByType.get(type) ?? 0 }))
      },
      announcements: announcements.rows[0],
      telemetry: {
        acceptedSamplesLast24h: telemetry.rows[0]!.n,
        retentionDays: config.telemetryRetentionDays
      }
    });
  });

  // ---- Users ----------------------------------------------------------------
  // Optional case-insensitive search on name or email. The user's text is escaped for LIKE
  // (so % and _ match only themselves) and passed as a bound parameter, never concatenated.
  router.get('/users', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { limit, offset } = pagination(req.query, 100);
    const role = typeof req.query.role === 'string' ? req.query.role : null;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const { q } = parseBody(schemas.userSearchQuery, req.query);
    // Backslash is PostgreSQL's default LIKE escape character.
    const pattern = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const { rows } = await db.query(
      `SELECT u.id, u.email, u.full_name AS "fullName", u.role, u.status, u.created_at AS "createdAt",
              b.id AS "assignedBusId", b.code AS "assignedBusCode", r.code AS "assignedRouteCode", count(*) OVER() AS total
         FROM users u
         LEFT JOIN assignments a ON a.driver_id = u.id AND a.active
         LEFT JOIN buses b ON b.id = a.bus_id
         LEFT JOIN routes r ON r.id = a.route_id
        WHERE ($1::text IS NULL OR u.role = $1) AND ($2::text IS NULL OR u.status = $2)
          AND ($3::text IS NULL OR u.full_name ILIKE $3 OR u.email ILIKE $3)
        ORDER BY u.role, u.full_name, u.id LIMIT $4 OFFSET $5`,
      [role, status, pattern, limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/student-invitations', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(z.strictObject({ email: z.string().trim().toLowerCase().max(254).pipe(z.email()) }), req.body);
    const invitation = randomToken();
    const { rows } = await db.query<{ expires_at: Date }>(
      'INSERT INTO student_invitations (token_hash, email, created_by) VALUES ($1, $2, $3) RETURNING expires_at',
      [sha256(invitation), body.email, actor(req)]
    );
    res.set('Cache-Control', 'no-store').status(201).json({ invitation, expiresAt: rows[0]!.expires_at });
  });

  router.post('/drivers', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(schemas.userPatch, req.body);
    if (id === actor(req) && body.status === 'disabled') {
      throw fail(422, 'CANNOT_DISABLE_SELF', 'You cannot disable your own account.');
    }
    const affectedBusIds: number[] = [];
    const previousByBus = new Map<number, number | null>();
    const updated = await withTransaction(db, async (c) => {
      // A college administrator cannot disable a platform owner. Platform access is removed only by the
      // platform administration CLI, which records the change in the platform audit trail.
      if (body.status === 'disabled') {
        const grant = await c.query('SELECT 1 FROM public.platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [id]);
        if (grant.rowCount) throw fail(409, 'PLATFORM_ADMIN_PROTECTED', 'This account holds platform access and cannot be disabled from a college dashboard.');
      }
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
          "UPDATE trips SET status = 'ended', ended_at = now(), end_reason = 'administrative' WHERE driver_id = $1 AND status = 'active' RETURNING id, bus_id",
          [id]
        );
        for (const t of trips.rows) {
          await c.query(
            'UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now() WHERE bus_id = $1 AND trip_id = $2',
            [t.bus_id, t.id]
          );
          affectedBusIds.push(t.bus_id);
        }
        const released = await c.query<{ id: number; bus_id: number }>(
          'UPDATE assignments SET active = false, ended_at = now() WHERE driver_id = $1 AND active RETURNING id, bus_id',
          [id]
        );
        for (const r of released.rows) {
          await recordDriverNotification(c, { driverId: id, assignmentId: r.id, kind: 'revoked' });
          await c.query('UPDATE bus_live SET version = version + 1, updated_at = now() WHERE bus_id = $1', [r.bus_id]);
          affectedBusIds.push(r.bus_id);
        }
        for (const cleared of await clearLiveAssignments(c, affectedBusIds)) previousByBus.set(cleared.busId, cleared.previousRouteId);
      }
      return u.rows[0]!;
    });
    if (body.status === 'disabled') hub.disconnectUser(id);
    await publishBuses(req.user!.collegeId, affectedBusIds.map((busId) => ({ busId, previousRouteId: previousByBus.get(busId) ?? null })));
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
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const { limit, offset } = pagination(req.query, 100);
    const { rows } = await db.query(
      `SELECT b.id, b.code, b.capacity, b.status, b.registration_number AS "registrationNumber",
              (SELECT u.full_name FROM assignments a JOIN users u ON u.id = a.driver_id WHERE a.bus_id = b.id AND a.active) AS "driverName",
              (SELECT r.code FROM assignments a JOIN routes r ON r.id = a.route_id WHERE a.bus_id = b.id AND a.active) AS "routeCode",
              count(*) OVER() AS total
         FROM buses b ORDER BY b.code, b.id LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json(page(rows, limit, offset));
  });

  router.post('/buses', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(schemas.busCreate, req.body);
    const bus = await withTransaction(db, async (c) => {
      const inserted = await c.query<{ id: number; code: string; capacity: number; status: string }>(
        `INSERT INTO buses (code, capacity, registration_number) VALUES ($1, $2, $3) RETURNING id, code, capacity, status, registration_number AS "registrationNumber"`,
        [body.code, body.capacity, body.registrationNumber?.toUpperCase() ?? null]
      ).catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'A bus with this code or registration number already exists.');
        throw err;
      });
      await c.query('INSERT INTO bus_live (bus_id) VALUES ($1)', [inserted.rows[0]!.id]);
      return inserted.rows[0]!;
    });
    await audit(db, actor(req), 'bus.created', 'bus', bus.id, { code: bus.code });
    res.status(201).json({ bus });
  });

  router.patch('/buses/:id', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(schemas.busPatch, req.body);
    const released: { driverId: number; routeId: number }[] = [];
    let previousRouteId: number | null = null;
    const bus = await withTransaction(db, async (c) => {
      const current = await c.query<{ id: number }>('SELECT id FROM buses WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) throw fail(404, 'NOT_FOUND', 'Bus not found.');
      if (body.capacity !== undefined) {
        const overCapacity = await c.query("SELECT 1 FROM trips WHERE bus_id = $1 AND status = 'active' AND passenger_count > $2", [id, body.capacity]);
        if (overCapacity.rowCount) throw fail(409, 'CAPACITY_EXCEEDED', 'Capacity cannot be below the reported passenger count.');
      }
      if (body.status === 'disabled') {
        const live = await c.query('SELECT 1 FROM trips WHERE bus_id = $1 AND status = \'active\'', [id]);
        if (live.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the active trip before disabling this bus.');
        const ended = await c.query<{ id: number; driver_id: number; route_id: number }>(
          'UPDATE assignments SET active = false, ended_at = now() WHERE bus_id = $1 AND active RETURNING id, driver_id, route_id', [id]
        );
        for (const r of ended.rows) await recordDriverNotification(c, { driverId: r.driver_id, assignmentId: r.id, kind: 'revoked' });
        released.push(...ended.rows.map((r) => ({ driverId: r.driver_id, routeId: r.route_id })));
      }
      const updated = await c.query(
        `UPDATE buses SET code = COALESCE($2, code), capacity = COALESCE($3, capacity),
                status = COALESCE($4, status), registration_number = CASE WHEN $5 THEN $6 ELSE registration_number END, updated_at = now()
          WHERE id = $1 RETURNING id, code, capacity, status, registration_number AS "registrationNumber"`,
        [id, body.code ?? null, body.capacity ?? null, body.status ?? null, body.registrationNumber !== undefined, body.registrationNumber?.toUpperCase() ?? null]
      ).catch((err: { code?: string }) => {
        if (err.code === '23505') throw fail(409, 'CODE_TAKEN', 'A bus with this code or registration number already exists.');
        throw err;
      });
      if (body.status === 'disabled') {
        // A disabled bus is not live on any route: clear its assignment-based route and any live state.
        previousRouteId = (await clearLiveAssignments(c, [id]))[0]?.previousRouteId ?? null;
      }
      await c.query('UPDATE bus_live SET version = version + 1, updated_at = now() WHERE bus_id = $1', [id]);
      return updated.rows[0];
    });
    await audit(db, actor(req), 'bus.updated', 'bus', id, { changes: Object.keys(body) });
    // A bus has at most one active assignment (unique index), so at most one driver is notified.
    await publishBuses(req.user!.collegeId, [{ busId: id, driverId: released[0]?.driverId ?? null, previousRouteId }]);
    for (const r of released) hub.releaseDriverRoute(r.driverId, r.routeId);
    res.json({ bus });
  });

  // ---- Routes, stops and schedules ------------------------------------
  router.get('/routes', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { limit, offset } = pagination(req.query, 100);
    const [routes, total] = await Promise.all([
      listRoutes(db, { includeDisabled: true, limit, offset }),
      countRoutes(db, true)
    ]);
    res.json({ routes, total, limit, offset });
  });

  router.post('/routes', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const route = await getRoute(db, idParam(req.params.id), true);
    if (!route) throw fail(404, 'NOT_FOUND', 'Route not found.');
    res.json({ route });
  });

  router.patch('/routes/:id', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(schemas.routePatch, req.body);
    const endedByBus = new Map<number, number>();
    const previousByBus = new Map<number, number | null>();
    const releasedDrivers: number[] = [];
    await withTransaction(db, async (c) => {
      const current = await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rowCount) throw fail(404, 'NOT_FOUND', 'Route not found.');
      if (body.status === 'disabled') {
        const live = await c.query("SELECT 1 FROM trips WHERE route_id = $1 AND status = 'active'", [id]);
        if (live.rowCount) throw fail(409, 'TRIP_ACTIVE', 'End the active trip on this route before disabling it.');
        const ended = await c.query<{ id: number; bus_id: number; driver_id: number }>(
          'UPDATE assignments SET active = false, ended_at = now() WHERE route_id = $1 AND active RETURNING id, bus_id, driver_id', [id]
        );
        for (const row of ended.rows) {
          await recordDriverNotification(c, { driverId: row.driver_id, assignmentId: row.id, kind: 'revoked' });
          endedByBus.set(row.bus_id, row.driver_id);
        }
        releasedDrivers.push(...ended.rows.map((row) => row.driver_id));
        for (const cleared of await clearLiveAssignments(c, [...endedByBus.keys()])) previousByBus.set(cleared.busId, cleared.previousRouteId);
      }
      await c.query(
        'UPDATE routes SET name = COALESCE($2, name), status = COALESCE($3, status), updated_at = now() WHERE id = $1',
        [id, body.name ?? null, body.status ?? null]
      );
      await c.query(
        'UPDATE bus_live SET version = version + 1, updated_at = now() WHERE route_id = $1 OR bus_id = ANY($2::bigint[])',
        [id, [...endedByBus.keys()]]
      );
    });
    await audit(db, actor(req), 'route.updated', 'route', id, { changes: Object.keys(body) });
    // Every bus last reported on this route, plus any bus whose driver was just released.
    const onRoute = await db.query<{ bus_id: number }>(
      'SELECT bl.bus_id FROM bus_live bl JOIN buses b ON b.id = bl.bus_id WHERE bl.route_id = $1', [id]
    );
    const busIds = new Set<number>([...onRoute.rows.map((r) => r.bus_id), ...endedByBus.keys()]);
    await publishBuses(req.user!.collegeId, [...busIds].map((busId) => ({ busId, driverId: endedByBus.get(busId), previousRouteId: previousByBus.get(busId) })));
    for (const driverId of releasedDrivers) hub.releaseDriverRoute(driverId, id);
    res.json({ route: await getRoute(db, id, true) });
  });

  router.put('/routes/:id/stops', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(schemas.schedulesReplace, req.body);
    const times = body.schedules.map((s) => s.departureTime);
    if (new Set(times).size !== times.length) {
      throw fail(400, 'DUPLICATE_DEPARTURE', 'Each departure time may appear only once per route.');
    }
    await withTransaction(db, async (c) => {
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
    });
    await audit(db, actor(req), 'route.schedules_replaced', 'route', id, { count: body.schedules.length });
    res.json({ route: await getRoute(db, id, true) });
  });

  // ---- Assignments ------------------------------------------------------
  router.get('/assignments', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(schemas.assignmentCreate, req.body);
    const created = await withTransaction(db, async (c) => {
      // Lock the driver and bus rows so that two administrators assigning the same driver or bus cannot both pass the checks.
      // The unique indexes on assignments remain the final guard.
      await c.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [body.driverId]);
      await c.query('SELECT id FROM buses WHERE id = $1 FOR UPDATE', [body.busId]);
      const driver = await c.query<{ role: string; status: string }>('SELECT role, status FROM users WHERE id = $1', [body.driverId]);
      if (driver.rows[0]?.role !== 'driver') throw fail(422, 'INVALID_DRIVER', 'Selected user is not a driver.');
      if (driver.rows[0].status !== 'active') throw fail(409, 'DRIVER_DISABLED', 'Selected driver is disabled.');
      const bus = await c.query<{ status: string }>('SELECT status FROM buses WHERE id = $1', [body.busId]);
      if (!bus.rows[0]) throw fail(404, 'NOT_FOUND', 'Bus not found.');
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
    });
    await audit(db, actor(req), 'assignment.created', 'assignment', created.id, body);
    const changes: { busId: number; driverId?: number; previousRouteId: number | null }[] = [
      { busId: body.busId, driverId: body.driverId, previousRouteId: created.previousRouteId }
    ];
    if (created.replaced) {
      const old = created.replaced;
      await audit(db, actor(req), 'assignment.ended', 'assignment', body.replacesAssignmentId!, { replacedBy: created.id });
      if (old.bus_id !== body.busId) changes.push({ busId: old.bus_id, previousRouteId: old.previousRouteId });
      if (old.driver_id !== body.driverId || old.route_id !== body.routeId) hub.releaseDriverRoute(old.driver_id, old.route_id);
    }
    await publishBuses(req.user!.collegeId, changes);
    hub.notifyUser(body.driverId, 'assignment:assigned', { busId: body.busId, routeId: body.routeId });
    res.status(201).json({ assignmentId: created.id });
  });

  router.patch('/assignments/:id', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    parseBody(schemas.assignmentPatch, req.body);
    const ended = await withTransaction(db, async (c) => {
      const a = await c.query<{ bus_id: number; driver_id: number; route_id: number; active: boolean }>(
        'SELECT bus_id, driver_id, route_id, active FROM assignments WHERE id = $1 FOR UPDATE', [id]
      );
      if (!a.rows[0]) throw fail(404, 'NOT_FOUND', 'Assignment not found.');
      if (!a.rows[0].active) return null;
      await c.query('UPDATE assignments SET active = false, ended_at = COALESCE(ended_at, now()) WHERE id = $1', [id]);
      await recordDriverNotification(c, { driverId: a.rows[0].driver_id, assignmentId: id, kind: 'revoked' });
      // Revocation ends any active trip on the bus (its record is kept), clears the live route and stops GPS acceptance.
      const [cleared] = await clearLiveAssignments(c, [a.rows[0].bus_id]);
      return { ...a.rows[0], previousRouteId: cleared?.previousRouteId ?? null };
    });
    if (ended) {
      await audit(db, actor(req), 'assignment.ended', 'assignment', id, {});
      await publishBuses(req.user!.collegeId, [{ busId: ended.bus_id, driverId: ended.driver_id, previousRouteId: ended.previousRouteId }]);
      hub.releaseDriverRoute(ended.driver_id, ended.route_id);
    }
    res.json({ ok: true });
  });

  // ---- Trips and incidents ----------------------------------------------
  router.get('/trips', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    parseBody(schemas.incidentPatch, req.body);
    const { rows } = await db.query(
      `UPDATE incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, now()), resolved_by = CASE WHEN status = 'open' THEN $2 ELSE resolved_by END
        WHERE id = $1 RETURNING id, status, resolved_at AS "resolvedAt"`,
      [id, actor(req)]
    );
    if (!rows[0]) throw fail(404, 'NOT_FOUND', 'Incident not found.');
    await audit(db, actor(req), 'incident.resolved', 'incident', id, {});
    hub.publishOperation(req.user!.collegeId, 'incidents');
    res.json({ incident: rows[0] });
  });

  // ---- Announcements ----------------------------------------------------
  router.get('/announcements', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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
    const db = collegeDb(pool, req.user!.collegeId);
    const body = parseBody(schemas.announcementCreate, req.body);
    const { rows } = await db.query(
      `INSERT INTO announcements (title, body, severity, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, title, body, severity, published, expires_at AS "expiresAt"`,
      [body.title, body.body, body.severity, body.expiresAt ?? null, actor(req)]
    );
    await audit(db, actor(req), 'announcement.created', 'announcement', rows[0]!.id, { severity: body.severity });
    hub.publishOperation(req.user!.collegeId, 'announcements');
    res.status(201).json({ announcement: rows[0] });
  });

  router.patch('/announcements/:id', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(schemas.announcementPatch, req.body);
    const { rows } = await db.query('UPDATE announcements SET published = $2 WHERE id = $1 RETURNING id, published', [id, body.published]);
    if (!rows[0]) throw fail(404, 'NOT_FOUND', 'Announcement not found.');
    await audit(db, actor(req), 'announcement.updated', 'announcement', id, { published: body.published });
    hub.publishOperation(req.user!.collegeId, 'announcements');
    res.json({ announcement: rows[0] });
  });

  // ---- Audit ---------------------------------------------------------------
  router.get('/audit', async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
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

