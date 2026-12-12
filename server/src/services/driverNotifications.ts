import type { Db, Queryable } from '../db.js';
import { fail } from '../lib/http.js';

export type DriverNotificationKind = 'assigned' | 'revoked';

export interface DriverNotificationInput {
  driverId: number;
  assignmentId: number;
  kind: DriverNotificationKind;
}

export interface DriverNotificationView {
  id: number;
  kind: DriverNotificationKind;
  busCode: string;
  routeName: string;
  firstStop: string | null;
  lastStop: string | null;
  createdAt: string;
  readAt: string | null;
  assignmentId: number;
  /** False once the assignment has ended, so the driver is not sent to a current assignment that no longer exists. */
  assignmentActive: boolean;
}

/** Name of the first and last stop of a route in order, or nulls when the route has no stops. */
async function stopBounds(c: Queryable, routeId: number): Promise<{ first: string | null; last: string | null }> {
  const { rows } = await c.query<{ first: string | null; last: string | null }>(
    `SELECT (SELECT name FROM stops WHERE route_id = $1 ORDER BY position ASC LIMIT 1) AS first,
            (SELECT name FROM stops WHERE route_id = $1 ORDER BY position DESC LIMIT 1) AS last`,
    [routeId]
  );
  return { first: rows[0]?.first ?? null, last: rows[0]?.last ?? null };
}

/**
 * Records a notification inside the caller's transaction, so it commits or rolls back with the assignment change.
 * The bus code, route name and stops are read from the assignment itself, so callers pass only ids.
 * A repeat for the same driver, assignment and kind is ignored, which prevents duplicates from retries.
 */
export async function recordDriverNotification(c: Queryable, input: DriverNotificationInput): Promise<void> {
  const { rows } = await c.query<{ bus_code: string; route_id: number; route_name: string; college_id: number }>(
    `SELECT b.code AS bus_code, r.id AS route_id, r.name AS route_name, a.college_id
       FROM assignments a JOIN buses b ON b.id = a.bus_id JOIN routes r ON r.id = a.route_id
      WHERE a.id = $1`,
    [input.assignmentId]
  );
  const a = rows[0];
  if (!a) throw fail(404, 'NOT_FOUND', 'Assignment not found.');
  const stops = await stopBounds(c, a.route_id);
  // The college comes from the assignment, not from the connection's tenant context. A write outside a
  // college-scoped connection would otherwise take the default college, and the composite key would refuse it.
  await c.query(
    `INSERT INTO driver_notifications (college_id, driver_id, assignment_id, kind, bus_code, route_name, first_stop, last_stop)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (driver_id, assignment_id, kind) DO NOTHING`,
    [a.college_id, input.driverId, input.assignmentId, input.kind, a.bus_code, a.route_name, stops.first, stops.last]
  );
}

/** The signed-in driver's own notifications, newest first, with the unread count. Tenant views limit the rows to the caller's college. */
export async function listDriverNotifications(db: Db, driverId: number): Promise<{ items: DriverNotificationView[]; unreadCount: number }> {
  const { rows } = await db.query<DriverNotificationView>(
    `SELECT n.id, n.kind, n.bus_code AS "busCode", n.route_name AS "routeName", n.first_stop AS "firstStop",
            n.last_stop AS "lastStop", n.created_at AS "createdAt", n.read_at AS "readAt",
            n.assignment_id AS "assignmentId", a.active AS "assignmentActive"
       FROM driver_notifications n JOIN assignments a ON a.id = n.assignment_id
      WHERE n.driver_id = $1
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 50`,
    [driverId]
  );
  const unread = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM driver_notifications WHERE driver_id = $1 AND read_at IS NULL',
    [driverId]
  );
  return { items: rows, unreadCount: unread.rows[0]?.n ?? 0 };
}

/** Marks one of the caller's own notifications read. Another driver's notification is reported as not found. */
export async function markDriverNotificationRead(db: Db, driverId: number, id: number): Promise<void> {
  const { rowCount } = await db.query(
    'UPDATE driver_notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND driver_id = $2',
    [id, driverId]
  );
  if (!rowCount) throw fail(404, 'NOT_FOUND', 'Notification not found.');
}

export async function markAllDriverNotificationsRead(db: Db, driverId: number): Promise<void> {
  await db.query('UPDATE driver_notifications SET read_at = now() WHERE driver_id = $1 AND read_at IS NULL', [driverId]);
}
