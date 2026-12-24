import type { FreshnessThresholds } from '@campusbus/shared';
import { collegeDb, type Db } from '../db.js';
import { isChatMember } from '../services/chat.js';
import { consumeSocketTicket, validPlatformSockets } from '../lib/socketTickets.js';
import { driverRouteSnapshot, routeSnapshot, studentRouteSnapshot, fleetRows, platformFleetSnapshot, toBusLive } from '../services/live.js';
import type { RealtimeAuthority } from './hubCore.js';

/** Database-backed authority, loaded only in platform/tenant workers or legacy local tests. */
export function localRealtimeAuthority(db: Db, thresholds?: FreshnessThresholds): RealtimeAuthority {
  return {
    async consume(ticket, origin) {
      const s = await consumeSocketTicket(db, ticket, origin);
      if (!s) return undefined;
      return { userId: s.user_id, collegeId: s.college_id, role: s.role, sessionHash: s.token_hash, scope: s.scope, expiresAt: s.expires_at.getTime() };
    },
    async authorizeRoute(me, routeId) {
      const tenant = collegeDb(db, me.collegeId);
      const { rows } = me.role === 'driver'
        ? await tenant.query(`SELECT 1 FROM assignments a JOIN routes r ON r.id = a.route_id
              WHERE a.driver_id = $1 AND a.active AND a.route_id = $2 AND r.status = 'active'`, [me.userId, routeId])
        : await tenant.query("SELECT 1 FROM routes WHERE id = $1 AND (status = 'active' OR $2::boolean)", [routeId, me.role === 'admin']);
      return rows.length > 0;
    },
    routeSnapshot(me, routeId) {
      const tenant = collegeDb(db, me.collegeId);
      return me.role === 'driver' ? driverRouteSnapshot(tenant, routeId, me.userId, thresholds)
        : me.role === 'admin' ? routeSnapshot(tenant, routeId, thresholds) : studentRouteSnapshot(tenant, routeId, thresholds);
    },
    authorizeChat(me, tripId) { return isChatMember(collegeDb(db, me.collegeId), tripId, me.userId); },
    async fleetSnapshot(me) {
      const rows = await fleetRows(collegeDb(db, me.collegeId));
      const now = Date.now();
      return { buses: rows.map(r => toBusLive(r, now, thresholds)), serverTime: new Date(now).toISOString() };
    },
    platformFleetSnapshot: () => platformFleetSnapshot(db, thresholds),
    validPlatform: hashes => validPlatformSockets(db, hashes),
    async validCollege(hashes) {
      const { rows } = await db.query<{ token_hash: string; user_id: number; college_id: number; role: string }>(
        `SELECT s.token_hash, u.id AS user_id, u.college_id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
         JOIN colleges c ON c.id = u.college_id AND c.status = 'active'
         WHERE s.scope = 'college' AND s.token_hash = ANY($1::text[]) AND s.revoked_at IS NULL AND s.expires_at > now()
           AND u.status = 'active' AND NOT u.must_change_password`, [hashes]);
      return rows;
    }
  };
}
