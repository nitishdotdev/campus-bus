import { routeExists, getRoute } from '../src/services/catalog.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { collegeDb, createPool } from '../src/db.js';
import { migrate } from '../src/cli/migrate.js';
import { studentFleetRows, studentRouteSnapshot } from '../src/services/live.js';
import { hashPassword } from '../src/lib/passwords.js';

// Regression: a student may see a bus only through a current, valid driver assignment on the same active route.
// bus_live.route_id is a cache of that assignment, so a stale or seeded value must never make an unassigned bus visible.
const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';

let pool: pg.Pool;
let sql: (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;
let closeAdmin: () => Promise<void>;

interface Ids {
  collegeId: number;
  routeActive: number;
  routeDisabled: number;
  driverOk: number;
  driverDisabled: number;
  driverBus: number;
  driverWrong: number;
  driverRoute: number;
}

const ids = {} as Ids;
const bus: Record<string, number> = {};

async function insertBus(code: string, status: 'active' | 'disabled' = 'active'): Promise<number> {
  const rows = await sql('INSERT INTO buses (code, capacity, college_id, status) VALUES ($1, 30, $2, $3) RETURNING id', [code, ids.collegeId, status]);
  const id = Number(rows[0]!.id);
  await sql('INSERT INTO bus_live (bus_id, college_id, route_id) VALUES ($1, $2, NULL)', [id, ids.collegeId]);
  return id;
}

async function setLiveRoute(busId: number, routeId: number | null): Promise<void> {
  await sql('UPDATE bus_live SET route_id = $2 WHERE bus_id = $1', [busId, routeId]);
}

async function assign(driverId: number, busId: number, routeId: number, active = true): Promise<void> {
  await sql(
    `INSERT INTO assignments (driver_id, bus_id, route_id, active, ended_at, college_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [driverId, busId, routeId, active, active ? null : new Date(), ids.collegeId]
  );
}

async function visibleCodes(): Promise<string[]> {
  const rows = await studentFleetRows(collegeDb(pool, ids.collegeId));
  return rows.map((r) => r.bus_code).sort();
}

async function routeCodes(routeId: number): Promise<string[]> {
  const buses = await studentRouteSnapshot(collegeDb(pool, ids.collegeId), routeId);
  return buses.map((b) => b.busCode).sort();
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);

  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: 'http://127.0.0.1:5173', API_PROXY_SECRET: 'x'.repeat(32) });
  pool = createPool(config);
  const raw = new pg.Client({ connectionString: TEST_DB });
  await raw.connect();
  sql = async (text, params = []) => (await raw.query(text, params)).rows as Array<Record<string, unknown>>;
  closeAdmin = () => raw.end();

  const hash = await hashPassword('availability-test-password');
  ids.collegeId = Number((await sql(`INSERT INTO colleges (slug, name) VALUES ('availability-campus', 'Availability campus') RETURNING id`))[0]!.id);
  const route = async (code: string, status: string) =>
    Number((await sql(`INSERT INTO routes (code, name, college_id, status) VALUES ($1, $1, $2, $3) RETURNING id`, [code, ids.collegeId, status]))[0]!.id);
  ids.routeActive = await route('RA', 'active');
  ids.routeDisabled = await route('RD', 'disabled');
  const user = async (email: string, role: string, status: string) =>
    Number((await sql(
      'INSERT INTO users (email, full_name, role, status, password_hash, college_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [email, email, role, status, hash, ids.collegeId]
    ))[0]!.id);
  ids.driverOk = await user('driver-ok@availability.test', 'driver', 'active');
  ids.driverDisabled = await user('driver-off@availability.test', 'driver', 'disabled');
  // The schema allows one active assignment per driver, so each active-assignment case gets its own driver.
  ids.driverBus = await user('driver-bus@availability.test', 'driver', 'active');
  ids.driverWrong = await user('driver-wrong@availability.test', 'driver', 'active');
  ids.driverRoute = await user('driver-route@availability.test', 'driver', 'active');

  bus.valid = await insertBus('V-1');
  bus.unassignedStale = await insertBus('U-1');
  bus.endedAssignment = await insertBus('E-1');
  bus.disabledDriver = await insertBus('D-1');
  bus.disabledBus = await insertBus('X-1', 'disabled');
  bus.wrongRoute = await insertBus('W-1');
  bus.inactiveRoute = await insertBus('R-1');

  // The only bus with a current assignment, on its active route, with an enabled driver.
  await assign(ids.driverOk, bus.valid, ids.routeActive);
  await setLiveRoute(bus.valid, ids.routeActive);

  // Stale route with no assignment at all.
  await setLiveRoute(bus.unassignedStale, ids.routeActive);

  // Assignment ended, but bus_live still names the route.
  await assign(ids.driverOk, bus.endedAssignment, ids.routeActive, false);
  await setLiveRoute(bus.endedAssignment, ids.routeActive);

  // Assignment is current, but the driver is disabled.
  await assign(ids.driverDisabled, bus.disabledDriver, ids.routeActive);
  await setLiveRoute(bus.disabledDriver, ids.routeActive);

  // Assignment and route are fine, but the bus itself is disabled.
  await assign(ids.driverBus, bus.disabledBus, ids.routeActive);
  await setLiveRoute(bus.disabledBus, ids.routeActive);

  // Current assignment is on RA, but the live cache points at a different route.
  await assign(ids.driverWrong, bus.wrongRoute, ids.routeActive);
  await setLiveRoute(bus.wrongRoute, ids.routeDisabled);

  // Current assignment on a route that is no longer active.
  await assign(ids.driverRoute, bus.inactiveRoute, ids.routeDisabled);
  await setLiveRoute(bus.inactiveRoute, ids.routeDisabled);
});

afterAll(async () => {
  await pool?.end();
  await closeAdmin?.();
});

describe('student availability requires a current, valid driver assignment', () => {
  it('lists only the bus with a current assignment on its active route and an enabled driver', async () => {
    expect(await visibleCodes()).toEqual(['V-1']);
  });

  it('does not list an unassigned bus, even when bus_live still names a route', async () => {
    expect(await visibleCodes()).not.toContain('U-1');
  });

  it('does not list a bus whose assignment has ended', async () => {
    expect(await visibleCodes()).not.toContain('E-1');
  });

  it('does not list a bus whose driver is disabled', async () => {
    expect(await visibleCodes()).not.toContain('D-1');
  });

  it('does not list a disabled bus', async () => {
    expect(await visibleCodes()).not.toContain('X-1');
  });

  it('does not list a bus whose live route differs from its assignment', async () => {
    expect(await visibleCodes()).not.toContain('W-1');
  });

  it('does not list a bus on an inactive route', async () => {
    expect(await visibleCodes()).not.toContain('R-1');
  });

  it('a single route view applies the same rule and shows only the bus with a current assignment', async () => {
    // U-1 points at this route in bus_live but has no assignment; W-1 is assigned to a different route.
    expect(await routeCodes(ids.routeActive)).toEqual(['V-1']);
  });

  it('a route view shows nothing for a disabled bus, a disabled driver or an inactive route', async () => {
    const active = await routeCodes(ids.routeActive);
    expect(active).not.toContain('D-1');
    expect(active).not.toContain('X-1');
    expect(await routeCodes(ids.routeDisabled)).toEqual([]);
  });

  it('stops listing the bus as soon as its current assignment ends, and lists it again when restored', async () => {
    expect(await visibleCodes()).toContain('V-1');
    await sql('UPDATE assignments SET active = false, ended_at = now() WHERE bus_id = $1 AND active', [bus.valid]);
    expect(await visibleCodes()).not.toContain('V-1');
    await sql('UPDATE assignments SET active = true, ended_at = NULL WHERE bus_id = $1 AND route_id = $2', [bus.valid, ids.routeActive]);
    expect(await visibleCodes()).toEqual(['V-1']);
  });
});

it('matches full route visibility for live reads, including disabled and missing routes', async () => {
  const tenant = collegeDb(pool, ids.collegeId);
  for (const includeDisabled of [true, false]) {
    for (const id of [ids.routeActive, ids.routeDisabled, -1]) {
      const visible = await routeExists(tenant, id, includeDisabled);
      expect(visible).toBe(Boolean(await getRoute(tenant, id, includeDisabled)));
      expect(visible).toBe(id === ids.routeActive || (id === ids.routeDisabled && includeDisabled));
    }
  }
});
