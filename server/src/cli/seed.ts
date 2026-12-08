import { loadConfig } from '../config.js';
import { createPool, withTransaction } from '../db.js';
import { hashPassword } from '../lib/passwords.js';
import { isEntrypoint } from '../lib/entry.js';

/** Advisory lock key that serialises concurrent seed runs. */
const SEED_LOCK = 7300001;
const DEMO_DOMAIN = '%@campusbus.test';

/**
 * Development demo data only. Refuses to run in production, requires an explicit
 * DEMO_PASSWORD, and refuses to add fictional accounts to a database that already
 * holds real accounts. All people are fictional (*.test addresses), and routes, stops
 * and schedules are PLACEHOLDERS: they are labelled UNVERIFIED and must be replaced
 * with surveyed data before real use.
 */
export async function seedDemo(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadConfig(env);
  if (config.env === 'production') throw new Error('Refusing to seed demonstration data: NODE_ENV is production.');
  if (!config.demoPassword) {
    throw new Error('DEMO_PASSWORD is required for the development seed (at least 10 characters).');
  }
  const pool = createPool(config);
  const pw = await hashPassword(config.demoPassword);
  try {
    await withTransaction(pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK]);
      const existing = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE email LIKE $1`, [DEMO_DOMAIN]);
      if ((existing.rows[0]?.n ?? 0) > 0) {
        console.log('Demo data already present; nothing to do.');
        return;
      }
      const real = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE email NOT LIKE $1`, [DEMO_DOMAIN]);
      if ((real.rows[0]?.n ?? 0) > 0) {
        throw new Error('Refusing to seed: this database already contains non-demo accounts. Seed only an empty development database.');
      }
      const users: Record<string, number> = {};
      for (const [email, name, role] of [
        ['admin@campusbus.test', 'Demo Administrator', 'admin'],
        ['driver1@campusbus.test', 'Demo Driver One', 'driver'],
        ['driver2@campusbus.test', 'Demo Driver Two', 'driver'],
        ['student@campusbus.test', 'Demo Student', 'student']
      ] as const) {
        const r = await c.query<{ id: number }>(
          'INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING id',
          [email, name, role, pw]
        );
        users[email] = r.rows[0]!.id;
      }
      const buses: Record<string, number> = {};
      for (const code of ['CB-01', 'CB-02', 'CB-03']) {
        const r = await c.query<{ id: number }>('INSERT INTO buses (code, capacity) VALUES ($1, 40) RETURNING id', [code]);
        buses[code] = r.rows[0]!.id;
        await c.query('INSERT INTO bus_live (bus_id) VALUES ($1)', [r.rows[0]!.id]);
      }
      // Placeholder coordinates near Ghaziabad. NOT surveyed; verify before operation.
      const routes = [
        {
          code: 'R-1 (UNVERIFIED)',
          name: 'Placeholder route A',
          stops: [
            ['Main Gate (placeholder)', 28.6692, 77.4538],
            ['Hostel Block (placeholder)', 28.6712, 77.4571],
            ['Library (placeholder)', 28.6735, 77.4602],
            ['Academic Block (placeholder)', 28.6758, 77.4636]
          ]
        },
        {
          code: 'R-2 (UNVERIFIED)',
          name: 'Placeholder route B',
          stops: [
            ['Railway Station (placeholder)', 28.6650, 77.4470],
            ['Market Square (placeholder)', 28.6686, 77.4503],
            ['Campus Gate (placeholder)', 28.6725, 77.4540]
          ]
        }
      ];
      const routeIds: number[] = [];
      for (const rt of routes) {
        const r = await c.query<{ id: number }>('INSERT INTO routes (code, name) VALUES ($1, $2) RETURNING id', [rt.code, rt.name]);
        routeIds.push(r.rows[0]!.id);
        for (const [i, [name, lat, lng]] of rt.stops.entries()) {
          await c.query('INSERT INTO stops (route_id, position, name, lat, lng) VALUES ($1, $2, $3, $4, $5)', [r.rows[0]!.id, i, name, lat, lng]);
        }
        await c.query("INSERT INTO schedules (route_id, departure_time, days) VALUES ($1, '08:00', $2)", [r.rows[0]!.id, [1, 2, 3, 4, 5]]);
        await c.query("INSERT INTO schedules (route_id, departure_time, days) VALUES ($1, '17:00', $2)", [r.rows[0]!.id, [1, 2, 3, 4, 5]]);
      }
      await c.query('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3)', [users['driver1@campusbus.test'], buses['CB-01'], routeIds[0]]);
      await c.query('INSERT INTO assignments (driver_id, bus_id, route_id) VALUES ($1, $2, $3)', [users['driver2@campusbus.test'], buses['CB-02'], routeIds[1]]);
      await c.query('UPDATE bus_live SET route_id = $2, version = version + 1 WHERE bus_id = $1', [buses['CB-01'], routeIds[0]]);
      await c.query('UPDATE bus_live SET route_id = $2, version = version + 1 WHERE bus_id = $1', [buses['CB-02'], routeIds[1]]);
      await c.query(
        "INSERT INTO announcements (title, body, severity, created_by) VALUES ('Demo announcement', 'Placeholder schedules are unverified. This is demo data.', 'info', $1)",
        [users['admin@campusbus.test']]
      );
      console.log('Demo accounts created with the password from DEMO_PASSWORD (development only).');
    });
  } finally {
    await pool.end();
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  seedDemo().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
