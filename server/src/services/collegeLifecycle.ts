import type { PoolClient } from 'pg';
import type { Queryable } from '../db.js';
import { withTransaction } from '../db.js';
import { fail } from '../lib/http.js';
import { auditPlatform } from '../lib/audit.js';
import { announceRevocation } from '../lib/sessions.js';
import { recordDriverNotification } from './driverNotifications.js';
import { clearLiveAssignments } from './liveAssignment.js';

export type CollegeStatus = 'active' | 'suspended' | 'archived';
export type LifecycleAction = 'suspend' | 'reactivate' | 'archive' | 'unarchive';

/**
 * Allowed transitions. Archival is reversible: an archived college returns to suspended first, and must be
 * reactivated deliberately. Nothing reaches 'active' directly from 'archived'.
 */
// `audit` is the past-tense event name written to the audit log, so each history row reads as something that happened.
const TRANSITIONS: Record<LifecycleAction, { from: CollegeStatus[]; to: CollegeStatus; closes: boolean; audit: string }> = {
  suspend: { from: ['active'], to: 'suspended', closes: true, audit: 'college.suspended' },
  reactivate: { from: ['suspended'], to: 'active', closes: false, audit: 'college.reactivated' },
  archive: { from: ['active', 'suspended'], to: 'archived', closes: true, audit: 'college.archived' },
  unarchive: { from: ['archived'], to: 'suspended', closes: false, audit: 'college.unarchived' }
};

/** The message shown to users of a college that is not active. Carries no operational detail. */
export function collegeBlockedError(status: CollegeStatus): { code: string; message: string } {
  return status === 'archived'
    ? { code: 'COLLEGE_ARCHIVED', message: 'This college has been archived. Its CampusBus access is closed.' }
    : { code: 'COLLEGE_SUSPENDED', message: 'CampusBus access for this college is suspended. Contact the platform operator.' };
}

export interface CollegeRow {
  id: number;
  slug: string;
  name: string;
  status: CollegeStatus;
  public_student_enrollment: boolean;
  status_reason: string | null;
  status_changed_at: Date;
  suspended_at: Date | null;
  archived_at: Date | null;
  created_at: Date;
}

const COLLEGE_COLUMNS = 'id, slug, name, status, public_student_enrollment, status_reason, status_changed_at, suspended_at, archived_at, created_at';

export async function loadCollege(db: Queryable, id: number): Promise<CollegeRow> {
  const { rows } = await db.query<CollegeRow>(`SELECT ${COLLEGE_COLUMNS} FROM colleges WHERE id = $1`, [id]);
  if (!rows[0]) throw fail(404, 'NOT_FOUND', 'College not found.');
  return rows[0];
}

export interface CollegeInput {
  slug: string;
  name: string;
}

export const TENANT_PROVISIONING_REASON = 'Awaiting operator provisioning of its isolated database runtime.';

/** Isolated production creates suspended, invitation-closed institutions until
 * an operator has provisioned the exact immutable tenant login and worker.
 * Development/legacy fixtures retain active creation. Slugs are never reused. */
export async function createCollege(db: Queryable, input: CollegeInput, actorId: number, options: { requiresProvisioning?: boolean } = {}): Promise<CollegeRow> {
  return withTransaction(db, async (c) => {
    try {
      const { rows } = await c.query<CollegeRow>(
        options.requiresProvisioning
          ? `INSERT INTO colleges (slug, name, status, public_student_enrollment, status_reason, suspended_at)
              VALUES ($1, $2, 'suspended', false, $3, now()) RETURNING ${COLLEGE_COLUMNS}`
          : `INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING ${COLLEGE_COLUMNS}`,
        options.requiresProvisioning ? [input.slug, input.name, TENANT_PROVISIONING_REASON] : [input.slug, input.name]
      );
      await auditPlatform(c, actorId, 'college.created', 'college', rows[0]!.id, options.requiresProvisioning
        ? { slug: input.slug, to: 'suspended', reason: TENANT_PROVISIONING_REASON, provisioningRequired: true }
        : { slug: input.slug });
      return rows[0]!;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw fail(409, 'SLUG_TAKEN', 'A college with this address already exists.');
      throw err;
    }
  });
}

export interface LifecycleResult {
  college: CollegeRow;
  endedTrips: number;
  releasedAssignments: number;
  revokedSessions: number;
  openIncidents: number;
}

/**
 * Applies one lifecycle transition inside one transaction.
 *
 * Suspension and archival close operations for the college in the same transaction:
 * - active trips are ended, so no bus keeps reporting as on a trip;
 * - assignments are released and drivers are told;
 * - college sessions are revoked. Platform sessions for the same accounts are not touched, so a platform
 *   administrator keeps platform access. Their college sessions are gone;
 * - sockets for the college are disconnected through LISTEN/NOTIFY, on every instance.
 *
 * Reactivation restores the status only. It does not restore trips or assignments, and users sign in again.
 * Historical records, foreign keys and trip history are never changed.
 *
 * A closing action with running trips needs endActiveTrips=true. Without it the operator gets 409
 * ACTIVE_TRIPS with the count, so ending live service is always a deliberate choice.
 */
export async function transitionCollege(
  db: Queryable,
  collegeId: number,
  action: LifecycleAction,
  actorId: number,
  options: { reason?: string; endActiveTrips?: boolean; acknowledgeOpenIncidents?: boolean; runtimeCollegeBindings?: ReadonlySet<number> }
): Promise<LifecycleResult> {
  const rule = TRANSITIONS[action];
  return withTransaction(db, async (c: PoolClient) => {
    const { rows: [current] } = await c.query<CollegeRow>(`SELECT ${COLLEGE_COLUMNS} FROM colleges WHERE id = $1 FOR UPDATE`, [collegeId]);
    if (!current) throw fail(404, 'NOT_FOUND', 'College not found.');
    if (!rule.from.includes(current.status)) {
      throw fail(409, 'INVALID_TRANSITION', `This college is ${current.status}, so it cannot be ${action}d.`, { from: current.status, action });
    }

    if (rule.to === 'active' && options.runtimeCollegeBindings && !options.runtimeCollegeBindings.has(collegeId)) {
      throw fail(409, 'COLLEGE_RUNTIME_PROVISIONING_REQUIRED',
        'This college needs an operator-provisioned isolated database runtime before activation. No access has been enabled.');
    }

    let endedTrips = 0;
    let releasedAssignments = 0;
    let revokedSessions = 0;
    let openIncidents = 0;

    if (rule.closes) {
      const { rows: active } = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM trips WHERE college_id = $1 AND status = 'active'",
        [collegeId]
      );
      const activeTrips = active[0]?.n ?? 0;
      if (activeTrips > 0 && !options.endActiveTrips) {
        throw fail(409, 'ACTIVE_TRIPS', `${activeTrips} trip(s) are running. Confirm that they should end before continuing.`, { activeTrips });
      }

      // Unresolved emergency incidents stay on record and remain visible to platform operators. The operator
      // must acknowledge them before a college with open incidents is suspended or archived.
      const { rows: incidents } = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM incidents WHERE college_id = $1 AND status = 'open'",
        [collegeId]
      );
      openIncidents = incidents[0]?.n ?? 0;
      if (openIncidents > 0 && !options.acknowledgeOpenIncidents) {
        throw fail(409, 'OPEN_INCIDENTS', `${openIncidents} emergency incident(s) are unresolved. Acknowledge them before continuing.`, { openIncidents });
      }

      // Trips first, then assignments, matching the lock order used by telemetry and trip completion.
      const trips = await c.query<{ id: number; bus_id: number }>(
        "UPDATE trips SET status = 'ended', ended_at = now(), end_reason = 'administrative' WHERE college_id = $1 AND status = 'active' RETURNING id, bus_id",
        [collegeId]
      );
      endedTrips = trips.rows.length;
      for (const t of trips.rows) {
        await c.query(
          'UPDATE bus_live SET trip_active = false, version = version + 1, updated_at = now() WHERE bus_id = $1 AND trip_id = $2',
          [t.bus_id, t.id]
        );
      }

      const released = await c.query<{ id: number; bus_id: number; driver_id: number }>(
        'UPDATE assignments SET active = false, ended_at = now() WHERE college_id = $1 AND active RETURNING id, bus_id, driver_id',
        [collegeId]
      );
      releasedAssignments = released.rows.length;
      for (const r of released.rows) {
        await recordDriverNotification(c, { driverId: r.driver_id, assignmentId: r.id, kind: 'revoked' });
      }
      await clearLiveAssignments(c, released.rows.map((r) => r.bus_id));

      // Only college sessions. Platform-scoped sessions are never revoked by a college action.
      const revoked = await c.query(
        `UPDATE sessions SET revoked_at = now()
          WHERE scope = 'college' AND revoked_at IS NULL
            AND user_id IN (SELECT id FROM users WHERE college_id = $1)`,
        [collegeId]
      );
      revokedSessions = revoked.rowCount ?? 0;
      await announceRevocation(c, { collegeId });
    }

    const reason = options.reason?.trim() || null;
    // The reason stays with a suspended or archived college, and is cleared only on reactivation.
    const { rows: [updated] } = await c.query<CollegeRow>(
      `UPDATE colleges
          SET status = $2,
              public_student_enrollment = CASE WHEN $2 <> 'active' THEN false ELSE public_student_enrollment END,
              status_reason = CASE WHEN $2 = 'active' THEN NULL ELSE COALESCE($3, status_reason) END,
              status_changed_at = now(),
              suspended_at = CASE WHEN $2 = 'suspended' AND $4 = 'active' THEN now() ELSE suspended_at END,
              archived_at = CASE WHEN $2 = 'archived' THEN now() ELSE archived_at END
        WHERE id = $1
        RETURNING ${COLLEGE_COLUMNS}`,
      [collegeId, rule.to, reason, current.status]
    );

    if (rule.closes && current.public_student_enrollment) {
      await auditPlatform(c, actorId, 'college.public_enrollment_disabled', 'college', collegeId, { from: true, to: false });
    }
    await auditPlatform(c, actorId, rule.audit, 'college', collegeId, {
      from: current.status,
      to: rule.to,
      reason: reason,
      endedTrips,
      releasedAssignments,
      revokedSessions
    });
    return { college: updated!, endedTrips, releasedAssignments, revokedSessions, openIncidents };
  });
}

export interface CollegeListQuery {
  status?: CollegeStatus;
  q?: string;
  limit: number;
  offset: number;
}

export async function listColleges(db: Queryable, query: CollegeListQuery) {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.status) {
    params.push(query.status);
    conditions.push(`c.status = $${params.length}`);
  }
  if (query.q) {
    // Escape LIKE wildcards so the search text is matched literally.
    const pattern = `%${query.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    params.push(pattern);
    conditions.push(`(c.name ILIKE $${params.length} ESCAPE '\\' OR c.slug ILIKE $${params.length} ESCAPE '\\')`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(query.limit, query.offset);
  const { rows } = await db.query<CollegeRow & { member_count: number; bus_count: number; active_trips: number; total: number }>(
    `SELECT c.id, c.slug, c.name, c.status, c.public_student_enrollment, c.status_reason, c.status_changed_at, c.suspended_at, c.archived_at, c.created_at,
            (SELECT count(*)::int FROM users u WHERE u.college_id = c.id AND u.membership_ended_at IS NULL) AS member_count,
            (SELECT count(*)::int FROM buses b WHERE b.college_id = c.id AND b.archived_at IS NULL) AS bus_count,
            (SELECT count(*)::int FROM trips t WHERE t.college_id = c.id AND t.status = 'active') AS active_trips,
            count(*) OVER ()::int AS total
       FROM colleges c
       ${where}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { items: rows.map(toListItem), total: rows[0]?.total ?? (await countColleges(db, where, params.slice(0, -2))) };
}

async function countColleges(db: Queryable, where: string, params: unknown[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM colleges c ${where}`, params);
  return rows[0]?.n ?? 0;
}

function toListItem(r: CollegeRow & { member_count: number; bus_count: number; active_trips: number }) {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    status: r.status,
    publicStudentEnrollment: r.public_student_enrollment,
    statusReason: r.status_reason,
    statusChangedAt: r.status_changed_at,
    suspendedAt: r.suspended_at,
    archivedAt: r.archived_at,
    createdAt: r.created_at,
    memberCount: r.member_count,
    busCount: r.bus_count,
    activeTrips: r.active_trips
  };
}

export async function collegeDetail(db: Queryable, collegeId: number) {
  const college = await loadCollege(db, collegeId);
  const [counts, history] = await Promise.all([
    db.query<{ members: number; admins: number; drivers: number; students: number; buses: number; routes: number; active_trips: number; open_incidents: number }>(
      `SELECT
         (SELECT count(*)::int FROM users WHERE membership_ended_at IS NULL AND college_id = $1) AS members,
         (SELECT count(*)::int FROM users WHERE membership_ended_at IS NULL AND college_id = $1 AND role = 'admin') AS admins,
         (SELECT count(*)::int FROM users WHERE membership_ended_at IS NULL AND college_id = $1 AND role = 'driver') AS drivers,
         (SELECT count(*)::int FROM users WHERE membership_ended_at IS NULL AND college_id = $1 AND role = 'student') AS students,
         (SELECT count(*)::int FROM buses WHERE college_id = $1 AND archived_at IS NULL) AS buses,
         (SELECT count(*)::int FROM routes WHERE college_id = $1) AS routes,
         (SELECT count(*)::int FROM trips WHERE college_id = $1 AND status = 'active') AS active_trips,
         (SELECT count(*)::int FROM incidents WHERE college_id = $1 AND status = 'open') AS open_incidents`,
      [collegeId]
    ),
    db.query<{ action: string; at: Date; actor_id: number | null; meta: Record<string, unknown> }>(
      `SELECT action, created_at AS at, actor_id, meta FROM audit_events
        WHERE entity = 'college' AND entity_id = $1 AND action LIKE 'college.%'
        ORDER BY created_at DESC, id DESC LIMIT 50`,
      [String(collegeId)]
    )
  ]);
  const c = counts.rows[0]!;
  return {
    college: toListItem({ ...college, member_count: c.members, bus_count: c.buses, active_trips: c.active_trips }),
    counts: { members: c.members, admins: c.admins, drivers: c.drivers, students: c.students, buses: c.buses, routes: c.routes, activeTrips: c.active_trips, openIncidents: c.open_incidents },
    history: history.rows.map((h) => ({ action: h.action, at: h.at, actorId: h.actor_id, reason: (h.meta.reason as string | null) ?? null, from: h.meta.from ?? null, to: h.meta.to ?? null }))
  };
}

/**
 * Second check for trip operations, inside their transaction. Middleware already refuses a suspended college's
 * sessions. This guards against a request that reached the service by another route, or a status change that
 * landed between the middleware and the trip write. The shared lock on the college row keeps a concurrent
 * suspension from committing in between.
 */
export async function assertUserCollegeActive(c: Queryable, userId: number): Promise<void> {
  const { rows } = await c.query<{ status: CollegeStatus }>(
    'SELECT c.status FROM users u JOIN colleges c ON c.id = u.college_id WHERE u.id = $1 FOR SHARE OF c',
    [userId]
  );
  const status = rows[0]?.status;
  if (status && status !== 'active') {
    const blocked = collegeBlockedError(status);
    throw fail(403, blocked.code, blocked.message);
  }
}

