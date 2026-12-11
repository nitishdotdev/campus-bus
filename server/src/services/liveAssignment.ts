import type { PoolClient } from 'pg';

export interface ClearedBus {
  busId: number;
  /** The route the bus was live on before it was cleared, or null if it had none. */
  previousRouteId: number | null;
}

/**
 * Clears the live association of buses whose assignment has just ended (revoked, released by a
 * driver or route being disabled, or a bus or driver being disabled). Must run inside the same
 * transaction that ended the assignment.
 *
 * bus_live.route_id is the route of the bus's current live assignment: admin assignment sets it and
 * trip start copies it from the assignment. So when an assignment ends, it must be cleared.
 *
 * Effects:
 * - Any active trip on these buses is ended. GPS acceptance requires an active trip, so telemetry from
 *   the revoked assignment is rejected from this point on.
 * - Live progress and the last accepted position are reset, so an old location is not presented as current.
 * - The version increases, so every subscriber replaces its state.
 *
 * Not touched: buses, routes, stops, schedules, trips (historical), telemetry samples and the trip's
 * chat history. A trip that completes normally never calls this, so its assignment stays valid.
 */
export async function clearLiveAssignments(c: PoolClient, busIds: number[]): Promise<ClearedBus[]> {
  const ids = [...new Set(busIds)];
  if (ids.length === 0) return [];
  // Match the trip-first lock order of telemetry and normal trip completion.
  await c.query(
    "UPDATE trips SET status = 'ended', ended_at = now(), end_reason = 'administrative' WHERE bus_id = ANY($1::bigint[]) AND status = 'active'",
    [ids]
  );
  const before = await c.query<{ bus_id: number; route_id: number | null }>(
    'SELECT bus_id, route_id FROM bus_live WHERE bus_id = ANY($1::bigint[]) FOR UPDATE',
    [ids]
  );
  await c.query(
    `UPDATE bus_live
        SET route_id = NULL, trip_active = false, source = NULL,
            lat = NULL, lng = NULL, accuracy_m = NULL, heading_deg = NULL, speed_mps = NULL,
            recorded_at = NULL, received_at = NULL, next_stop_index = 0,
            version = version + 1, updated_at = now()
      WHERE bus_id = ANY($1::bigint[])`,
    [ids]
  );
  return before.rows.map((r) => ({ busId: r.bus_id, previousRouteId: r.route_id }));
}
