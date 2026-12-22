import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { isEntrypoint } from '../lib/entry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const migrationsDir = path.resolve(here, '../../migrations');
const LOCK_KEY = 827_341_001;

export async function migrate(
  databaseUrl: string,
  databaseSsl: boolean,
  log = console.log,
  dir: string = migrationsDir
): Promise<string[]> {
  const pool = createPool({ databaseUrl, databaseSsl }, { statementTimeoutMs: 0 });
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("SET lock_timeout = '5s'");
    // Serialise concurrent migrators (e.g. two Render instances starting at once).
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set(
      (await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version)
    );
    const files = (await readdir(dir)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${(err as Error).message}`);
      }
    }
    if (applied.length === 0) log('schema is up to date');
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  const config = loadConfig();
  migrate(config.databaseUrl, config.databaseSsl).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
