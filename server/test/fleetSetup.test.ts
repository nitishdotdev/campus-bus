import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { collegeDb, createPool } from '../src/db.js';
import { migrate } from '../src/cli/migrate.js';
import { fleetSetupSummary, studentFleetRows } from '../src/services/live.js';
import { hashPassword } from '../src/lib/passwords.js';

// The administrator's fleet summary must agree with what students see, and must describe the missing step.
const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';

let pool: ReturnType<typeof createPool>;
let db: ReturnType<typeof collegeDb>;
let admin: pg.Client;
let collegeId: number;
let busId: number;
let routeId: number;
let driverId: number;
let otherCollegeId: number;

beforeAll(async () => {
  admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(TEST_DB, false, () => undefined);
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: 'http://localhost:5173' });
  pool = createPool(config);
  collegeId = (await admin.query("INSERT INTO colleges (slug, name) VALUES ('fleet-setup', 'Fleet setup') RETURNING id")).rows[0].id;
  routeId = (await admin.query("INSERT INTO routes (code, name, status, college_id) VALUES ('R1', 'Route 1', 'active', $1) RETURNING id", [collegeId])).rows[0].id;
  driverId = (await admin.query(
    "INSERT INTO users (email, full_name, role, status, password_hash, college_id) VALUES ('fleet-driver@x.test', 'Fleet driver', 'driver', 'active', $1, $2) RETURNING id",
    [await hashPassword('correct-horse-1'), collegeId]
  )).rows[0].id;
  busId = (await admin.query("INSERT INTO buses (code, capacity, status, college_id) VALUES ('FB-1', 30, 'active', $1) RETURNING id", [collegeId])).rows[0].id;
  await admin.query('INSERT INTO bus_live (bus_id, college_id) VALUES ($1, $2)', [busId, collegeId]);
  const archiver = (await admin.query(
    "INSERT INTO users (email, full_name, role, status, password_hash, college_id) VALUES ('fleet-admin@x.test', 'Fleet admin', 'admin', 'active', $1, $2) RETURNING id",
    [await hashPassword('correct-horse-1'), collegeId]
  )).rows[0].id;
  await admin.query(
    "INSERT INTO buses (code, capacity, status, college_id, archived_at, archived_by) VALUES ('ARCHIVED', 30, 'active', $1, now(), $2)",
    [collegeId, archiver]
  );
  await admin.query(
    "INSERT INTO buses (code, capacity, status, college_id) VALUES ('DISABLED', 30, 'disabled', $1)",
    [collegeId]
  );
  otherCollegeId = (await admin.query(
    "INSERT INTO colleges (slug, name) VALUES ('other-fleet', 'Other fleet') RETURNING id"
  )).rows[0].id;
  await admin.query(
    "INSERT INTO buses (code, capacity, status, college_id) VALUES ('FB-1', 30, 'active', $1), ('FOREIGN', 30, 'active', $1)",
    [otherCollegeId]
  );
  db = collegeDb(pool, collegeId);
});

afterAll(async () => {
  await pool.end();
  await admin.end();
});

async function assign(active: boolean) {
  await admin.query('DELETE FROM assignments WHERE bus_id = $1', [busId]);
  await admin.query(
    'INSERT INTO assignments (driver_id, bus_id, route_id, active, ended_at, college_id) VALUES ($1, $2, $3, $4, $5, $6)',
    [driverId, busId, routeId, active, active ? null : new Date(), collegeId]
  );
  await admin.query('UPDATE bus_live SET route_id = $2 WHERE bus_id = $1', [busId, active ? routeId : null]);
}

describe('fleet setup summary', () => {
  it('explains an enabled bus with no assignment, and agrees that students see nothing', async () => {
    const summary = await fleetSetupSummary(db);
    expect(summary).toEqual({ enabledBuses: 1, enabledBusesWithoutAssignment: 1, studentVisibleBuses: 0 });
    expect(await studentFleetRows(db)).toHaveLength(0);
  });

  it('counts a bus once an enabled driver holds an active assignment on an active route', async () => {
    await assign(true);
    const summary = await fleetSetupSummary(db);
    expect(summary).toEqual({ enabledBuses: 1, enabledBusesWithoutAssignment: 0, studentVisibleBuses: 1 });
    expect((await studentFleetRows(db)).map((r) => r.bus_code)).toEqual(['FB-1']);
  });

  it('omits archived, disabled and other-college buses from the tenant summary', async () => {
    expect((await fleetSetupSummary(db)).enabledBuses).toBe(1);
    expect(await fleetSetupSummary(collegeDb(pool, otherCollegeId))).toEqual({
      enabledBuses: 2, enabledBusesWithoutAssignment: 2, studentVisibleBuses: 0
    });
  });

  it('distinguishes having an assignment from being visible on an active route', async () => {
    await assign(true);
    try {
      await admin.query("UPDATE routes SET status = 'disabled' WHERE id = $1", [routeId]);
      expect(await fleetSetupSummary(db)).toEqual({
        enabledBuses: 1, enabledBusesWithoutAssignment: 0, studentVisibleBuses: 0
      });
      expect(await studentFleetRows(db)).toHaveLength(0);
    } finally {
      await admin.query("UPDATE routes SET status = 'active' WHERE id = $1", [routeId]);
    }
  });

  it('stops counting the bus when the assignment is no longer active', async () => {
    await assign(false);
    const summary = await fleetSetupSummary(db);
    expect(summary.studentVisibleBuses).toBe(0);
    expect(summary.enabledBusesWithoutAssignment).toBe(1);
    expect(await studentFleetRows(db)).toHaveLength(0);
  });
});
