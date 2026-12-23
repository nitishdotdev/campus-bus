import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from './migrate.js';
import { seedDemo } from './seed.js';
import { recoveryBaseUrl } from './recovery-config.js';

/**
 * Recovery drill, run against a local PostgreSQL. It builds a source database from the
 * migrations and demo seed, backs it up with the real scripts, restores into an empty
 * second database, and compares row counts and content fingerprints. It exits non-zero on any mismatch.
 * It never touches DATABASE_URL, and it drops only the two databases it creates.
 */
const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '../../../scripts');

const runId = randomBytes(8).toString('hex');
const SRC = `campusbus_recovery_src_${runId}`;
const DST = `campusbus_recovery_dst_${runId}`;
const created: string[] = [];
const createdRoles: string[] = [];
const DEMO = 'recovery-demo-1';

function dbUrl(name: string): string {
  // Validated on every use, so a missing setting fails before the first connection.
  const u = new URL(recoveryBaseUrl(process.env));
  u.pathname = `/${name}`;
  return u.toString();
}

async function admin(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: dbUrl('postgres') });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

async function createDb(name: string): Promise<void> {
  await admin(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
  created.push(name);
}

/** Populate Growth Intelligence tables with synthetic records, when those migrations are present. */
async function seedGrowthFixtures(url: string, applied: readonly string[]): Promise<void> {
  const feedback = applied.includes('031_feedback.sql');
  const activity = applied.includes('032_meaningful_activity.sql');
  const consent = applied.includes('033_analytics_consent.sql');
  const schedule = applied.includes('034_founder_report_schedule.sql');
  const runtimeBinding = applied.includes('045_login_bound_tenants.sql');
  const features = applied.includes('035_analytics_feature_usage.sql');
  const attribution = applied.includes('036_analytics_campaign_attribution.sql');
  const exclusions = applied.includes('037_analytics_exclusions.sql');
  if (!feedback && !activity && !schedule && !exclusions && !runtimeBinding) return;

  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (feedback) {
      const submitted = await c.query(
        `INSERT INTO public.product_feedback (submitted_by, category, message, rating, status)
         SELECT id, 'bug', 'Synthetic recovery drill feedback.', 4, 'resolved'
           FROM public.users WHERE email = 'student@campusbus.test'`
      );
      const withdrawn = await c.query(
        `INSERT INTO public.product_feedback (submitted_by, category, message, rating, withdrawn_at)
         SELECT id, 'general', NULL, NULL, now()
           FROM public.users WHERE email = 'driver1@campusbus.test'`
      );
      if (submitted.rowCount !== 1 || withdrawn.rowCount !== 1) throw new Error('Expected two recovery feedback fixtures.');
      console.log('Seeded feedback fixtures: one submitted, one withdrawn.');
    }
    if (consent) {
      const eligibility = await c.query(`
        INSERT INTO public.analytics_eligibility (user_id, attested_at, expires_at)
        SELECT id, now() - interval '1 minute', now() + interval '1 day'
        FROM public.users WHERE email IN ('student@campusbus.test', 'driver1@campusbus.test')`);
      const grants = await c.query(`
        INSERT INTO public.analytics_consents (user_id, purpose_version)
        SELECT user_id, ${attribution ? 3 : features ? 2 : 1} FROM public.analytics_eligibility`);
      if (eligibility.rowCount !== 2 || grants.rowCount !== 2) throw new Error('Expected two recovery analytics grants.');
      console.log('Seeded analytics consent fixtures: one student and one driver.');
    }
    if (activity) {
      const observed = await c.query(
        consent ? `INSERT INTO public.meaningful_activity_days (user_id, active_on, role, grant_id)
          SELECT u.id, (now() AT TIME ZONE 'Asia/Kolkata')::date, u.role, c.grant_id
          FROM public.users u JOIN public.analytics_consents c ON c.user_id = u.id
          WHERE u.email IN ('student@campusbus.test', 'driver1@campusbus.test')`
          : `INSERT INTO public.meaningful_activity_days (user_id, active_on, role)
          SELECT id, (now() AT TIME ZONE 'Asia/Kolkata')::date, role FROM public.users
          WHERE email IN ('student@campusbus.test', 'driver1@campusbus.test')`
      );
      if (observed.rowCount !== 2) throw new Error('Expected a student and a driver recovery activity fixture.');
      console.log('Seeded activity fixtures: one student and one driver.');
    }
    if (features) {
      await c.query(`INSERT INTO public.analytics_feature_days (user_id, grant_id, active_on, feature)
        SELECT a.user_id, a.grant_id, a.active_on,
          CASE a.role WHEN 'student' THEN 'route_saved' ELSE 'production_trip_started' END
        FROM public.meaningful_activity_days a WHERE a.grant_id IS NOT NULL`);
      console.log('Seeded consent-linked feature observations.');
    }
    if (attribution) {
      await c.query(`INSERT INTO public.analytics_campaign_attribution
        (user_id, grant_id, source, medium, campaign, first_seen_on)
        SELECT user_id, grant_id, 'x', 'social', 'public-launch-2026-12', (now() AT TIME ZONE 'Asia/Kolkata')::date
        FROM public.analytics_consents`);
      console.log('Seeded approved synthetic campaign labels.');
    }
    if (exclusions) {
      const policy = await c.query(`
        INSERT INTO public.analytics_exclusions (user_id, reason)
        SELECT id, 'synthetic' FROM public.users WHERE email = 'student@campusbus.test'`);
      const audit = await c.query(`
        INSERT INTO public.analytics_exclusion_audit (subject_account_id, actor_account_id, new_reason)
        SELECT x.user_id, actor.id, x.reason FROM public.analytics_exclusions x
        CROSS JOIN LATERAL (SELECT id FROM public.users WHERE role = 'admin' ORDER BY id LIMIT 1) actor`);
      if (policy.rowCount !== 1 || audit.rowCount !== 1) throw new Error('Expected synthetic exclusion and audit fixtures.');
      console.log('Seeded a synthetic analytics exclusion policy and audit event.');
    }
    if (schedule) {
      await c.query(`INSERT INTO public.founder_report_schedule (singleton, through_date) VALUES (TRUE, DATE '2020-03-01')`);
      console.log('Seeded a report cutoff, with no report snapshot.');
    }
    if (runtimeBinding) {
      // A non-password fixture login in the disposable local cluster gives the
      // private binding map a nonempty owner-provisioned row to fingerprint.
      // The recovery drill never grants this role access to either database.
      const role = `cb_recovery_binding_${runId}`;
      await c.query(`CREATE ROLE ${pg.escapeIdentifier(role)} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      createdRoles.push(role);
      await c.query("SELECT campus_authz.bind_runtime($1::name,'tenant',id) FROM public.colleges WHERE slug='existing-campus'", [role]);
      console.log('Seeded one owner-bound runtime identity fixture.');
    }
  } finally {
    await c.end();
  }
}

type Snapshot = Map<string, { n: number; digest: string }>;

async function snapshot(url: string, probe = false): Promise<Snapshot> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await c.query("SET LOCAL TIME ZONE 'UTC'");
    if (probe) {
      // Negative control on the isolated restored seed only; never commit this change.
      const changed = await c.query('UPDATE public.buses SET capacity = capacity + 1 WHERE id = (SELECT min(id) FROM public.buses)');
      if (changed.rowCount !== 1) throw new Error('Recovery probe needs a seeded bus.');
    }
    const { rows } = await c.query<{ table_name: string; table_schema: string }>(
      "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema IN ('public','campus_authz') AND table_type = 'BASE TABLE' ORDER BY table_schema,table_name"
    );
    const result: Snapshot = new Map();
    for (const { table_name, table_schema } of rows) {
      // Small seeded fixtures only. Sort fixed-width row hashes, retaining duplicates
      // regardless of physical row order. Neither rows nor digests go to the log.
      const r = await c.query<{ n: number; digest: string }>(`
        SELECT count(*)::int AS n,
               encode(sha256(coalesce(string_agg(h, ''::bytea ORDER BY h), ''::bytea)), 'hex') AS digest
        FROM (
          SELECT sha256(convert_to(row_to_json(t)::text, 'UTF8')) AS h
          FROM ${pg.escapeIdentifier(table_schema)}.${pg.escapeIdentifier(table_name)} AS t
        ) AS hashed`);
      result.set(table_schema === 'public' ? table_name : `${table_schema}.${table_name}`, r.rows[0]!);
    }
    await c.query('ROLLBACK');
    return result;
  } finally {
    await c.end();
  }
}

function differences(source: Snapshot, restored: Snapshot): string[] {
  return [...new Set([...source.keys(), ...restored.keys()])].filter(name => {
    const a = source.get(name);
    const b = restored.get(name);
    return !a || !b || a.n !== b.n || a.digest !== b.digest;
  });
}

function log(step: string): void {
  console.log(`\n== ${step}`);
}

async function main(): Promise<void> {
  // Validate before allocating or touching any resources.
  const sourceUrl = dbUrl(SRC);
  const workDir = await mkdtemp(path.join(tmpdir(), 'cb-recovery-'));
  const dumpFile = path.join(workDir, 'campusbus.dump');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG'))),
    DATABASE_URL: sourceUrl, DATABASE_SSL: 'disable'
  };
  const node = process.execPath;
  let cleanupFailed = false;
  try {
    log('Create source database, migrate, seed demo data');
    await createDb(SRC);
    await createDb(DST);
    const sourceMigrations = await migrate(dbUrl(SRC), false, (l) => console.log(l));
    await seedDemo({ ...env, DEMO_PASSWORD: DEMO, NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    await seedGrowthFixtures(dbUrl(SRC), sourceMigrations);
    const source = await snapshot(dbUrl(SRC));

    log('Back up with scripts/db-backup.mjs');
    await exec(node, [path.join(scripts, 'db-backup.mjs'), dumpFile], { env });
    await exec(node, [path.join(scripts, 'db-backup.mjs'), dumpFile], { env }).then(
      () => {
        throw new Error('Backup overwrote an existing file.');
      },
      () => console.log('Refused to overwrite an existing backup file: OK')
    );

    log('Refuse a restore without --yes');
    await exec(node, [path.join(scripts, 'db-restore.mjs'), dumpFile], { env: { ...env, DATABASE_URL: dbUrl(DST) } }).then(
      () => {
        throw new Error('Restore ran without --yes.');
      },
      () => console.log('Restore without --yes refused: OK')
    );

    log('Reject a file that is not a backup');
    const junk = path.join(workDir, 'junk.dump');
    await writeFile(junk, 'this is not a database archive');
    await exec(node, [path.join(scripts, 'db-restore.mjs'), junk, '--yes'], { env: { ...env, DATABASE_URL: dbUrl(DST) } }).then(
      () => {
        throw new Error('A non-archive file was accepted.');
      },
      () => console.log('Non-archive file rejected: OK')
    );

    log('Restore into an empty database with scripts/db-restore.mjs');
    await exec(node, [path.join(scripts, 'db-restore.mjs'), dumpFile, '--yes'], { env: { ...env, DATABASE_URL: dbUrl(DST) } });
    const restored = await snapshot(dbUrl(DST));
    const mismatches = differences(source, restored);
    if (mismatches.length) throw new Error(`Row count or content mismatch: ${mismatches.join(', ')}`);
    console.log(`All ${source.size} tables match in row count and content.`);

    const probe = await snapshot(dbUrl(DST), true);
    if (probe.get('buses')?.n !== source.get('buses')?.n || !differences(source, probe).includes('buses')) {
      throw new Error('Recovery comparison missed a same-count bus change.');
    }
    console.log('Same-count content change detected and rolled back: OK');

    log('Restored database is migration-current (second migrate applies nothing)');
    const applied = await migrate(dbUrl(DST), false, () => undefined);
    if (applied.length !== 0) throw new Error(`Restored schema was not current: ${applied.join(', ')}`);
    console.log('Schema is current after restore: OK');

    log('Restore is repeatable (second restore onto a populated database)');
    await exec(node, [path.join(scripts, 'db-restore.mjs'), dumpFile, '--yes'], { env: { ...env, DATABASE_URL: dbUrl(DST) } });
    const again = await snapshot(dbUrl(DST));
    if (differences(source, again).length) throw new Error('Second restore changed row counts or content.');
    console.log('Second restore matches: OK');

  } finally {
    const cleanup = await Promise.allSettled([
      ...created.map(name => admin(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)}`)),
      rm(workDir, { recursive: true, force: true })
    ]);
    const roles = await Promise.allSettled(createdRoles.map(name => admin(`DROP ROLE ${pg.escapeIdentifier(name)}`)));
    cleanupFailed = [...cleanup, ...roles].some(item => item.status === 'rejected');
    if (cleanupFailed) console.error('Could not remove all disposable recovery resources.');
  }
  if (cleanupFailed) throw new Error('Recovery verification completed, but cleanup failed.');
  console.log('\nRECOVERY CHECK PASSED');
}

main().catch((err: unknown) => {
  console.error(`\nRECOVERY CHECK FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
