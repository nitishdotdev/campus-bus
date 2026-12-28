import type { Queryable } from '../db.js';

export interface StopDto {
  id: number;
  position: number;
  name: string;
  lat: number;
  lng: number;
}

export interface ScheduleDto {
  id: number;
  departureTime: string;
  arrivalTime: string | null;
  direction: string | null;
  days: number[];
}

export interface RouteDto {
  id: number;
  code: string;
  name: string;
  status: 'active' | 'disabled';
  stops: StopDto[];
  schedules: ScheduleDto[];
}

/** Loads routes with ordered stops and schedules in three queries (no N+1). */
export async function listRoutes(
  db: Queryable,
  opts: { includeDisabled: boolean; driverId?: number; routeId?: number; limit?: number; offset?: number }
): Promise<RouteDto[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!opts.includeDisabled) where.push("status = 'active'");
  if (opts.routeId !== undefined) {
    params.push(opts.routeId);
    where.push(`id = $${params.length}`);
  }
  if (opts.driverId !== undefined) {
    params.push(opts.driverId);
    where.push(`EXISTS (SELECT 1 FROM assignments WHERE active AND driver_id = $${params.length} AND route_id = routes.id)`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  let paging = '';
  if (opts.limit !== undefined) {
    params.push(opts.limit, opts.offset ?? 0);
    paging = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  }
  const routes = await db.query<{ id: number; code: string; name: string; status: 'active' | 'disabled' }>(
    `SELECT id, code, name, status FROM routes ${clause} ORDER BY code, id ${paging}`,
    params
  );
  if (routes.rows.length === 0) return [];
  const ids = routes.rows.map((r) => r.id);
  const stops = await db.query<{ id: number; route_id: number; position: number; name: string; lat: number; lng: number }>(
    'SELECT id, route_id, position, name, lat, lng FROM stops WHERE route_id = ANY($1::bigint[]) ORDER BY route_id, position',
    [ids]
  );
  const schedules = await db.query<{ id: number; route_id: number; departure_time: string; arrival_time: string | null; direction: string | null; days: number[] }>(
    'SELECT id, route_id, departure_time, arrival_time, direction, days FROM schedules WHERE route_id = ANY($1::bigint[]) ORDER BY departure_time',
    [ids]
  );
  const result = routes.rows.map<RouteDto>(r => ({ ...r, stops: [], schedules: [] }));
  const byId = new Map(result.map(route => [route.id, route]));
  for (const s of stops.rows) {
    byId.get(s.route_id)?.stops.push({ id: s.id, position: s.position, name: s.name, lat: s.lat, lng: s.lng });
  }
  for (const s of schedules.rows) {
    byId.get(s.route_id)?.schedules.push({
      id: s.id, departureTime: s.departure_time.slice(0, 5), arrivalTime: s.arrival_time?.slice(0, 5) ?? null,
      direction: s.direction, days: s.days
    });
  }
  return result;
}

/** Drivers require a separate assignment check. Call only with a college-scoped connection. */
export async function routeExists(db: Queryable, id: number, includeDisabled: boolean): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM routes WHERE id = $1 AND (status = 'active' OR $2::boolean)", [id, includeDisabled]);
  return rows.length > 0;
}

export async function getRoute(db: Queryable, id: number, includeDisabled: boolean, driverId?: number): Promise<RouteDto | null> {
  const [route] = await listRoutes(db, { includeDisabled, driverId, routeId: id });
  return route ?? null;
}

/** Total routes matching the same visibility rule as listRoutes, for pagination. */
export async function countRoutes(db: Queryable, includeDisabled: boolean): Promise<number> {
  const clause = includeDisabled ? '' : "WHERE status = 'active'";
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM routes ${clause}`);
  return rows[0]?.n ?? 0;
}
