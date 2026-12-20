import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { collegeDb } from '../src/db.js';
import { purgeExpired } from '../src/services/retention.js';

const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test');
url.pathname = '/campusbus_eta_cache_test';
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const fix = new Date();
const day = 86_400_000;
const fixAt = (ms: number) => new Date(fix.getTime() + ms);
type History = [string, number, number, number];
type Snapshot = {
  upcoming: [number, number, number, History | null][];
  history_epoch: string; history_from: string; history_until: string; history_hit: boolean;
};
let db: pg.Pool;
let routeId: number;
let busId: number;
let tripId: number;
let driverId: number;
let historyTrips: number[];

async function read(hint?: Snapshot, tenant = 1, hintStop = 1) {
  const scoped = collegeDb(db, tenant);
  const result = await scoped.query<Snapshot>(
    `SELECT (p.payload).upcoming, p.history_epoch, p.history_from, p.history_until, p.history_hit
       FROM campus_tenant.live_bus_projection_cached($1,$2,$3,$4,$5,$6,$7) p`,
    [busId, routeId, tripId, hintStop, hint?.history_epoch ?? null, hint?.history_from ?? null, hint?.history_until ?? null]
  );
  return result.rows[0];
}
async function changeTime(ms: number) {
  await db.query('UPDATE bus_live SET recorded_at = $2, received_at = $2 WHERE bus_id = $1', [busId, fixAt(ms)]);
}

describe('transactional historical ETA cache', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('DROP DATABASE IF EXISTS campusbus_eta_cache_test WITH (FORCE)');
      await admin.query('CREATE DATABASE campusbus_eta_cache_test');
    } finally { await admin.end(); }
    await migrate(url.toString(), false, () => undefined);
    db = new pg.Pool({ connectionString: url.toString() });
    const driver = (await db.query("INSERT INTO users (email,full_name,role,password_hash) VALUES ('eta@test.example','Synthetic ETA','driver','unused') RETURNING id")).rows[0];
    driverId = Number(driver.id);
    busId = Number((await db.query("INSERT INTO buses(code,capacity) VALUES ('ETA-CACHE',30) RETURNING id")).rows[0].id);
    routeId = Number((await db.query("INSERT INTO routes(code,name) VALUES ('ETA-CACHE','ETA cache') RETURNING id")).rows[0].id);
    await db.query("INSERT INTO stops(route_id,position,name,lat,lng) SELECT $1,n,'Stop '||n,28.6+n*0.001,77.4 FROM generate_series(0,2) n", [routeId]);
    const assignmentId = (await db.query('INSERT INTO assignments(driver_id,bus_id,route_id) VALUES($1,$2,$3) RETURNING id', [driverId,busId,routeId])).rows[0].id;
    tripId = Number((await db.query(`INSERT INTO trips (assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index)
      VALUES ($1,$2,$3,$4,'production','active',1) RETURNING id`,[assignmentId,driverId,busId,routeId])).rows[0].id);
    await db.query(`INSERT INTO bus_live (bus_id,route_id,trip_id,trip_active,source,lat,lng,recorded_at,received_at,next_stop_index)
      VALUES ($1,$2,$3,true,'production',28.6,77.4,$4,$4,1)
      ON CONFLICT (bus_id) DO UPDATE SET route_id=EXCLUDED.route_id,trip_id=EXCLUDED.trip_id,
      trip_active=true,source='production',lat=28.6,lng=77.4,recorded_at=$4,received_at=$4,next_stop_index=1`,[busId,routeId,tripId,fix]);
    historyTrips = (await db.query(`INSERT INTO trips
       (assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index,started_at,ended_at,end_reason,all_stops_confirmed)
      SELECT $1,$2,$3,$4,'production','ended',3,$5::timestamptz - g*interval '1 day' - interval '30 minutes',
             $5::timestamptz - g*interval '1 day','completed',true
      FROM generate_series(1,13) g RETURNING id`, [assignmentId,driverId,busId,routeId,fix])).rows.map(r => Number(r.id));
    await db.query(`INSERT INTO trip_stop_arrivals
        (trip_id,route_id,position,stop_id,arrived_at,previous_stop_id,segment_seconds,previous_dwell_seconds)
      SELECT t.id,s.route_id,s.position,s.id,t.started_at+s.position*interval '1 minute',
             prior.id, CASE WHEN prior.id IS NOT NULL THEN (t.id % 20)::int + 20 END,
             CASE WHEN prior.id IS NOT NULL THEN 5 END
        FROM trips t JOIN stops s ON s.route_id=t.route_id
        LEFT JOIN stops prior ON prior.route_id=s.route_id AND prior.position=s.position-1
       WHERE t.id = ANY($1::bigint[])`, [historyTrips]);
  });
  afterAll(async () => {
    await db?.end();
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try { await admin.query('DROP DATABASE IF EXISTS campusbus_eta_cache_test WITH (FORCE)'); }
    finally { await admin.end(); }
  });

  it('warms only the exact tenant/trip/cursor/time and omits redundant summaries', async () => {
    const cold = (await read())!;
    expect(cold.history_hit).toBe(false);
    expect(cold.upcoming.map(stop => stop[3]?.slice(0,2))).toEqual([['running',12], ['arrival',12]]);
    await changeTime(5_000);
    const hot = (await read(cold))!;
    expect(hot.history_hit).toBe(true);
    expect(hot.upcoming.map(stop => stop[3])).toEqual([null,null]);
    expect(await read(cold, 999_999)).toBeUndefined();
    await changeTime(-5_000);
    expect((await read(cold))?.history_hit).toBe(false);
    await changeTime(0);
  });

  it('recomputes the new running leg on advance and refuses reuse after a backward cursor', async () => {
    const cold = (await read())!;
    await db.query('UPDATE bus_live SET next_stop_index = 2 WHERE bus_id = $1', [busId]);
    const advanced = (await read(cold))!;
    const exact = (await read())!;
    expect(advanced.history_hit).toBe(true);
    expect(advanced.upcoming).toEqual(exact.upcoming);
    expect(advanced.upcoming.map(stop => stop[3]?.[0])).toEqual(['running']);
    await db.query('UPDATE bus_live SET next_stop_index = 1 WHERE bus_id = $1', [busId]);
    expect((await read(exact, 1, 2))?.history_hit).toBe(false);
  });

  it('invalidates on incident changes after the raw top-12 selection', async () => {
    const cold = (await read())!;
    const incident = (await db.query(`INSERT INTO incidents (type,bus_id,trip_id,reported_by)
       VALUES ('OTHER',$1,$2,$3) RETURNING id`, [busId,historyTrips[0],driverId])).rows[0].id;
    const excluded = (await read(cold))!;
    expect(excluded.history_hit).toBe(false);
    expect(excluded.history_epoch).not.toBe(cold.history_epoch);
    expect(excluded.upcoming.map(stop => stop[3]?.[1])).toEqual([11,11]);
    await db.query('DELETE FROM incidents WHERE id=$1', [incident]);
    expect((await read(excluded))?.upcoming).toEqual(cold.upcoming);
  });

  it('expires at future completion and 60-day boundaries, not just a wall-clock TTL', async () => {
    const prior = historyTrips[0];
    const saved = (await db.query('SELECT ended_at FROM trips WHERE id=$1',[prior])).rows[0].ended_at;
    await db.query('UPDATE trips SET ended_at=$2 WHERE id=$1',[prior,fixAt(10_000)]);
    const cold = (await read())!;
    expect(cold.upcoming[0]![3]?.[1]).toBe(11);
    await changeTime(9_000);
    expect((await read(cold))?.history_hit).toBe(true);
    await changeTime(10_000);
    expect((await read(cold))?.upcoming[0]![3]?.[1]).toBe(12);
    await db.query('UPDATE trips SET ended_at=$2 WHERE id=$1',[prior,saved]);
    await changeTime(0);
    await db.query('UPDATE trip_stop_arrivals SET arrived_at=$2, departed_at=NULL WHERE trip_id=$1 AND position=1',
      [historyTrips.at(-1),fixAt(-60*day + 12_000)]);
    const limited = (await read())!;
    await changeTime(11_000);
    expect((await read(limited))?.history_hit).toBe(true);
    await changeTime(13_000);
    expect((await read(limited))?.history_hit).toBe(false);
  });

  it('invalidates on retention, route edit and candidate-changing history but not harmless bookkeeping', async () => {
    const first = (await read())!;
    await db.query('UPDATE trips SET last_seq=last_seq+1 WHERE id=$1',[tripId]);
    const same = (await read(first))!;
    expect(same.history_hit).toBe(true);
    await purgeExpired(db, 7);
    const retained = (await read(first))!;
    expect(retained.history_hit).toBe(false);
    expect(retained.history_epoch).not.toBe(first.history_epoch);
    await db.query('UPDATE stops SET lat=lat+0.01 WHERE route_id=$1 AND position=1',[routeId]);
    const moved = (await read(retained))!;
    expect(moved.history_hit).toBe(false);
    expect(moved.upcoming.map(stop => stop[3])).toEqual([null,null]);
  });
});
