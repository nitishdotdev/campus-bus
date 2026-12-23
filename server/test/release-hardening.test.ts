import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { collegeDb } from '../src/db.js';
import { pagination } from '../src/lib/http.js';
import { beginChallenge, completeWithCode } from '../src/lib/platformMfa.js';
import { generateTotpSecret, totpAt } from '../src/lib/totp.js';
import { sealSecret } from '../src/lib/mfaSecrets.js';
import { randomBytes } from 'node:crypto';
import { fleetSetupSummary, getBusLive } from '../src/services/live.js';

const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test');
url.pathname = '/campusbus_hardening_test';
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';

const RUNTIME_ROLE = 'campusbus_least_priv_test';

let pool: pg.Pool;
let routeId: number;
let busId: number;
let tripId: number;
let driverId: number;

describe('release hardening regressions (migration 042, MFA lockout, pagination)', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('DROP DATABASE IF EXISTS campusbus_hardening_test WITH (FORCE)');
      await admin.query('CREATE DATABASE campusbus_hardening_test');
      await admin.query(`DROP ROLE IF EXISTS ${RUNTIME_ROLE}`);
      await admin.query(`CREATE ROLE ${RUNTIME_ROLE} NOSUPERUSER NOCREATEDB NOCREATEROLE NOLOGIN`);
    } finally {
      await admin.end();
    }
    await migrate(url.toString(), false, () => undefined);
    pool = new pg.Pool({ connectionString: url.toString() });
    await pool.query(`
      GRANT USAGE ON SCHEMA public, campus_tenant TO ${RUNTIME_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.trips, public.stops, public.routes, public.incidents, public.trip_stop_arrivals TO ${RUNTIME_ROLE};
      GRANT SELECT ON public.colleges, public.buses, public.bus_live, public.assignments, public.users, public.telemetry_samples TO ${RUNTIME_ROLE};
      GRANT SELECT ON campus_tenant.buses, campus_tenant.bus_live, campus_tenant.trips, campus_tenant.routes, campus_tenant.stops,
                      campus_tenant.assignments, campus_tenant.users, campus_tenant.incidents, campus_tenant.telemetry_samples,
                      campus_tenant.eta_history_epochs, campus_tenant.trip_stop_arrivals TO ${RUNTIME_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.college_id() TO ${RUNTIME_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.write_college_id() TO ${RUNTIME_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.live_bus_projection_cached_v2(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) TO ${RUNTIME_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${RUNTIME_ROLE};
    `);

    const fix = new Date('2026-12-20T09:00:00Z');
    driverId = Number((await pool.query("INSERT INTO users (email,full_name,role,password_hash) VALUES ('hardening@test.example','Hardening Driver','driver','unused') RETURNING id")).rows[0].id);
    busId = Number((await pool.query("INSERT INTO buses(code,capacity) VALUES ('HARD-1',40) RETURNING id")).rows[0].id);
    routeId = Number((await pool.query("INSERT INTO routes(code,name) VALUES ('H-1','Hardening Route') RETURNING id")).rows[0].id);
    await pool.query(
      "INSERT INTO stops(route_id,position,name,lat,lng) SELECT $1,n,'Stop '||n,28.6+n*0.001,77.4 FROM generate_series(0,3) n",
      [routeId]
    );
    const assignmentId = Number((await pool.query('INSERT INTO assignments(driver_id,bus_id,route_id) VALUES($1,$2,$3) RETURNING id', [driverId, busId, routeId])).rows[0].id);
    tripId = Number((await pool.query(
      "INSERT INTO trips (assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index,started_at) VALUES ($1,$2,$3,$4,'production','active',1,$5) RETURNING id",
      [assignmentId, driverId, busId, routeId, new Date(fix.getTime() - 600_000)]
    )).rows[0].id);
    await pool.query(
      `INSERT INTO bus_live (bus_id,route_id,trip_id,trip_active,source,lat,lng,accuracy_m,speed_mps,recorded_at,received_at,next_stop_index,version)
       VALUES ($1,$2,$3,true,'production',28.6005,77.4,8,7.5,$4,$4,1,1)
       ON CONFLICT (bus_id) DO UPDATE SET route_id=EXCLUDED.route_id,trip_id=EXCLUDED.trip_id,trip_active=true,source='production',
         lat=EXCLUDED.lat,lng=EXCLUDED.lng,accuracy_m=8,speed_mps=7.5,recorded_at=$4,received_at=$4,next_stop_index=1,version=1`,
      [busId, routeId, tripId, fix]
    );
    const histIds = (await pool.query(
      `INSERT INTO trips (assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index,started_at,ended_at,end_reason,all_stops_confirmed)
       SELECT $1,$2,$3,$4,'production','ended',4,$5::timestamptz - g*interval '1 day' - interval '30 minutes',$5::timestamptz - g*interval '1 day','completed',true
       FROM generate_series(1,5) g RETURNING id`,
      [assignmentId, driverId, busId, routeId, fix]
    )).rows.map(r => Number(r.id));
    await pool.query(
      `INSERT INTO trip_stop_arrivals (trip_id,route_id,position,stop_id,arrived_at,departed_at,previous_stop_id,segment_seconds,previous_dwell_seconds)
       SELECT t.id,s.route_id,s.position,s.id,t.started_at+s.position*interval '1 minute',
              t.started_at+s.position*interval '1 minute'+interval '5 seconds',
              prior.id, CASE WHEN prior.id IS NOT NULL THEN 55 END, CASE WHEN prior.id IS NOT NULL THEN 5 END
       FROM trips t JOIN stops s ON s.route_id=t.route_id
       LEFT JOIN stops prior ON prior.route_id=s.route_id AND prior.position=s.position-1
       WHERE t.id = ANY($1::bigint[])`,
      [histIds]
    );
  });

  afterAll(async () => {
    await pool?.end();
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query('DROP DATABASE IF EXISTS campusbus_hardening_test WITH (FORCE)');
      await admin.query(`DROP ROLE IF EXISTS ${RUNTIME_ROLE}`);
    } finally {
      await admin.end();
    }
  });

  it('bounds pagination offset and limit against non-finite values', () => {
    expect(pagination({ limit: 'Infinity', offset: 'Infinity' })).toEqual({ limit: 50, offset: 0 });
    expect(pagination({ limit: '999', offset: '1e20' }, 100)).toEqual({ limit: 100, offset: 1_000_000 });
    expect(pagination({ limit: '-5', offset: '-10' })).toEqual({ limit: 1, offset: 0 });
  });

  it('allows least-privilege DML on triggers without direct write access to eta_history_epochs', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${RUNTIME_ROLE}`);
      // Updating stops, routes, trips, incidents must succeed via SECURITY DEFINER triggers.
      await client.query('UPDATE public.routes SET name = name WHERE id = $1', [routeId]);
      await client.query('UPDATE public.trips SET last_seq = 1 WHERE id = $1', [tripId]);
      const inc = await client.query<{ id: number }>(
        "INSERT INTO public.incidents (type, bus_id, trip_id, reported_by) VALUES ('OTHER', $1, $2, $3) RETURNING id",
        [busId, tripId, driverId]
      );
      await client.query('DELETE FROM public.incidents WHERE id = $1', [inc.rows[0]!.id]);
      await client.query('UPDATE public.stops SET lat = lat + 0.0001 WHERE route_id = $1 AND position IN (1, 2)', [routeId]);
      // Direct write to eta_history_epochs must remain denied.
      await expect(client.query('DELETE FROM public.eta_history_epochs WHERE route_id = $1', [routeId])).rejects.toThrow(/permission denied/i);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('returns compact cached v2 payloads on hits and single-row advance, matching uncached counts', async () => {
    const scoped = collegeDb(pool, 1);
    const fix = new Date('2026-12-20T09:00:00Z');
    // Cold call primes cache
    const cold = await getBusLive(scoped, busId);
    expect(cold?.stopCount).toBe(4);
    expect(cold?.nextStopIndex).toBe(1);

    // Direct SQL check for v2 hit wire omission
    const { rows: [warmSql] } = await scoped.query<{ upcoming: unknown; stop_count: number | null; history_hit: boolean; history_epoch: string; history_from: string; history_until: string }>(
      `SELECT (p.payload).upcoming, (p.payload).stop_count, p.history_hit, p.history_epoch, p.history_from, p.history_until
         FROM campus_tenant.live_bus_projection_cached_v2($1,NULL,NULL,NULL,NULL,NULL,NULL) p`,
      [busId]
    );
    expect(warmSql!.history_hit).toBe(false);
    const { rows: [hitSql] } = await scoped.query<{ upcoming: unknown; stop_count: number | null; history_hit: boolean }>(
      `SELECT (p.payload).upcoming, (p.payload).stop_count, p.history_hit
         FROM campus_tenant.live_bus_projection_cached_v2($1,$2,$3,1,$4,$5,$6) p`,
      [busId, routeId, tripId, warmSql!.history_epoch, warmSql!.history_from, warmSql!.history_until]
    );
    expect(hitSql!.history_hit).toBe(true);
    expect(hitSql!.upcoming).toBeNull();
    expect(hitSql!.stop_count).toBeNull();

    // Advance stop cursor to 2: v2 returns only position 2
    await pool.query('UPDATE bus_live SET next_stop_index = 2, recorded_at = $2, received_at = $2 WHERE bus_id = $1', [busId, new Date(fix.getTime() + 5_000)]);
    const { rows: [advSql] } = await scoped.query<{ upcoming: [number, number, number, unknown][]; history_hit: boolean }>(
      `SELECT (p.payload).upcoming, p.history_hit
         FROM campus_tenant.live_bus_projection_cached_v2($1,$2,$3,1,$4,$5,$6) p`,
      [busId, routeId, tripId, warmSql!.history_epoch, warmSql!.history_from, warmSql!.history_until]
    );
    expect(advSql!.history_hit).toBe(true);
    expect(advSql!.upcoming).toHaveLength(1);
    expect(advSql!.upcoming[0]![2]).toBe(2);

    const advanced = await getBusLive(scoped, busId);
    expect(advanced?.stopCount).toBe(4);
    expect(advanced?.nextStopIndex).toBe(2);

    // fleetSetupSummary matches exact student visibility count
    const summary = await fleetSetupSummary(scoped);
    expect(summary.enabledBuses).toBe(1);
    expect(summary.studentVisibleBuses).toBe(1);
  });

  it('supersedes prior verify challenges and locks account after 10 persisted MFA failures', async () => {
    const key = randomBytes(32);
    const secret = generateTotpSecret();
    const adminId = Number((await pool.query(
      "INSERT INTO users (email,full_name,role,password_hash) VALUES ('mfa-lock@test.example','MFA Admin','admin','unused') RETURNING id"
    )).rows[0].id);
    await pool.query(
      'INSERT INTO platform_mfa_factors (user_id, secret_sealed, verified_at) VALUES ($1, $2, now())',
      [adminId, sealSecret(key, secret)]
    );
    const now = new Date();
    const first = await beginChallenge(pool, key, { id: adminId, email: 'mfa-lock@test.example' }, now);
    const second = await beginChallenge(pool, key, { id: adminId, email: 'mfa-lock@test.example' }, now);
    expect('token' in first && 'token' in second).toBe(true);
    if (!('token' in first) || !('token' in second)) return;

    // Prior open verify challenge must be invalidated.
    const staleOutcome = await completeWithCode(pool, key, first.token, totpAt(secret, now.getTime()), now, async () => true);
    expect(staleOutcome).toEqual({ ok: false, reason: 'CHALLENGE_INVALID' });

    // Record 10 persisted failures across multiple challenges and ensure even a valid code is refused.
    for (let i = 0; i < 10; i++) {
      const ch = await beginChallenge(pool, key, { id: adminId, email: 'mfa-lock@test.example' }, now);
      if (!('token' in ch)) throw new Error('expected challenge');
      await completeWithCode(pool, key, ch.token, '000000' === totpAt(secret, now.getTime()) ? '111111' : '000000', now, async () => true);
    }
    const lockedCh = await beginChallenge(pool, key, { id: adminId, email: 'mfa-lock@test.example' }, now);
    if (!('token' in lockedCh)) throw new Error('expected challenge');
    const lockedOutcome = await completeWithCode(pool, key, lockedCh.token, totpAt(secret, now.getTime()), now, async () => true);
    expect(lockedOutcome).toEqual({ ok: false, reason: 'CHALLENGE_EXHAUSTED' });
  });

  it('enforces tenant isolation and zero public.* grants on SECURITY DEFINER projection functions', async () => {
    const TENANT_ROLE = 'campusbus_tenant_only_test';
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP ROLE IF EXISTS ${TENANT_ROLE}`);
      await admin.query(`CREATE ROLE ${TENANT_ROLE} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN`);
    } finally {
      await admin.end();
    }
    const c2 = Number((await pool.query("INSERT INTO colleges (slug, name) VALUES ('hardening-b', 'Hardening College B') RETURNING id")).rows[0].id);
    const b2 = Number((await pool.query("INSERT INTO buses (college_id, code, capacity) VALUES ($1, 'HB-1', 40) RETURNING id", [c2])).rows[0].id);
    await pool.query('INSERT INTO bus_live (college_id, bus_id) VALUES ($1, $2)', [c2, b2]);

    await pool.query(`
      GRANT USAGE ON SCHEMA campus_tenant TO ${TENANT_ROLE};
      GRANT SELECT ON campus_tenant.buses, campus_tenant.bus_live, campus_tenant.trips, campus_tenant.routes, campus_tenant.stops,
                      campus_tenant.assignments, campus_tenant.users, campus_tenant.incidents, campus_tenant.telemetry_samples,
                      campus_tenant.eta_history_epochs, campus_tenant.trip_stop_arrivals TO ${TENANT_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.college_id() TO ${TENANT_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.live_bus_projection_cached(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) TO ${TENANT_ROLE};
      GRANT EXECUTE ON FUNCTION campus_tenant.live_bus_projection_cached_v2(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz) TO ${TENANT_ROLE};
    `);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${TENANT_ROLE}`);
      await client.query("SELECT set_config('search_path', 'pg_catalog, campus_tenant', true), set_config('campusbus.college_id', '1', true)");

      const ownV2 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached_v2($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [busId]);
      expect(ownV2.rows).toEqual([{ bus_id: busId }]);
      const ownV1 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [busId]);
      expect(ownV1.rows).toEqual([{ bus_id: busId }]);

      // Cross-tenant lookup must return 0 rows.
      const crossV2 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached_v2($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [b2]);
      expect(crossV2.rows).toEqual([]);
      const crossV1 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [b2]);
      expect(crossV1.rows).toEqual([]);

      // Unset / NULL college context must fail closed with 0 rows.
      await client.query("SELECT set_config('campusbus.college_id', '', true)");
      const nullV2 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached_v2($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [busId]);
      expect(nullV2.rows).toEqual([]);
      const nullV1 = await client.query('SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached($1,NULL,NULL,NULL,NULL,NULL,NULL) p', [busId]);
      expect(nullV1.rows).toEqual([]);

      // Direct public table reads and internal SECURITY DEFINER helpers must be denied.
      for (const stmt of [
        'SELECT count(*) FROM public.trip_stop_arrivals',
        'SELECT count(*) FROM public.buses',
        'SELECT campus_tenant.bump_eta_history_epochs(ARRAY[1::bigint])',
        'SELECT campus_tenant.bump_all_eta_history_epochs()'
      ]) {
        await client.query('SAVEPOINT expect_denied');
        await expect(client.query(stmt)).rejects.toThrow(/permission denied/i);
        await client.query('ROLLBACK TO SAVEPOINT expect_denied');
      }
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await pool.query(`
        REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA campus_tenant FROM ${TENANT_ROLE};
        REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA campus_tenant FROM ${TENANT_ROLE};
        REVOKE USAGE ON SCHEMA campus_tenant FROM ${TENANT_ROLE};
      `).catch(() => undefined);
      const admin2 = new pg.Client({ connectionString: adminUrl.toString() });
      await admin2.connect();
      try {
        await admin2.query(`DROP ROLE IF EXISTS ${TENANT_ROLE}`);
      } finally {
        await admin2.end();
      }
    }
  });
});
