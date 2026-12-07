import { execFile } from 'node:child_process';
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
 * second database, and compares every table's row count. It exits non-zero on any mismatch.
 * It never touches DATABASE_URL, and it drops only the two databases it creates.
 */
const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '../../../scripts');

const SRC = 'campusbus_recovery_src';
const DST = 'campusbus_recovery_dst';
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

async function resetDb(name: string): Promise<void> {
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${name}`);
}

async function tableCounts(url: string): Promise<Record<string, number>> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const { rows } = await c.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
    );
    const counts: Record<string, number> = {};
    for (const { table_name } of rows) {
      const r = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table_name}"`);
      counts[table_name] = r.rows[0]!.n;
    }
    return counts;
  } finally {
    await c.end();
  }
}

function log(step: string): void {
  console.log(`\n== ${step}`);
}

async function main(): Promise<void> {
  const workDir = await mkdtemp(path.join(tmpdir(), 'cb-recovery-'));
  const dumpFile = path.join(workDir, 'campusbus.dump');
  const env = { ...process.env, DATABASE_URL: dbUrl(SRC), DATABASE_SSL: 'disable' };
  const node = process.execPath;
  try {
    log('Create source database, migrate, seed demo data');
    await resetDb(SRC);
    await resetDb(DST);
    await migrate(dbUrl(SRC), false, (l) => console.log(l));
    await seedDemo({ ...env, DEMO_PASSWORD: DEMO, NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    const source = await tableCounts(dbUrl(SRC));
    console.log(JSON.stringify(source));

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
    const restored = await tableCounts(dbUrl(DST));
    console.log(JSON.stringify(restored));

    log('Compare row counts');
    const mismatches = Object.keys({ ...source, ...restored }).filter((t) => source[t] !== restored[t]);
    if (mismatches.length > 0) throw new Error(`Row counts differ after restore: ${mismatches.join(', ')}`);
    console.log(`All ${Object.keys(source).length} tables match.`);

    log('Restored database is migration-current (second migrate applies nothing)');
    const applied = await migrate(dbUrl(DST), false, () => undefined);
    if (applied.length !== 0) throw new Error(`Restored schema was not current: ${applied.join(', ')}`);
    console.log('Schema is current after restore: OK');

    log('Restore is repeatable (second restore onto a populated database)');
    await exec(node, [path.join(scripts, 'db-restore.mjs'), dumpFile, '--yes'], { env: { ...env, DATABASE_URL: dbUrl(DST) } });
    const again = await tableCounts(dbUrl(DST));
    if (JSON.stringify(again) !== JSON.stringify(source)) throw new Error('Second restore changed row counts.');
    console.log('Second restore matches: OK');

    console.log('\nRECOVERY CHECK PASSED');
  } finally {
    await admin(`DROP DATABASE IF EXISTS ${SRC} WITH (FORCE)`);
    await admin(`DROP DATABASE IF EXISTS ${DST} WITH (FORCE)`);
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error(`\nRECOVERY CHECK FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
