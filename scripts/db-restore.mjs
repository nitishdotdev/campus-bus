#!/usr/bin/env node
// Usage: node --env-file-if-exists=.env scripts/db-restore.mjs <file.dump> --yes
// Restores into DATABASE_URL, replacing objects that exist in the dump. Destructive, so --yes is required.
// The archive is listed first; a corrupt or non-custom-format file is rejected before anything changes.
import { existsSync } from 'node:fs';
import { assertCampusArchive, capture, databaseTarget, run } from './pg-tools.mjs';

const file = process.argv[2];
if (!file || !process.argv.includes('--yes')) {
  console.error('Usage: node scripts/db-restore.mjs <file.dump> --yes');
  console.error('Restoring replaces existing tables in DATABASE_URL. Add --yes to confirm.');
  process.exit(2);
}
if (!existsSync(file)) {
  console.error(`Backup file not found: ${file}`);
  process.exit(2);
}
const { url, env, label } = databaseTarget(process.env.DATABASE_URL, process.env.DATABASE_SSL === 'require');
const listing = await capture('pg_restore', ['--list', '--', file]);
assertCampusArchive(listing);
console.log(`Restoring ${file} into ${label}`);
await run('pg_restore', ['--single-transaction', '--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--dbname', url, '--', file], env);
console.log('Restore finished. Apply migrations and runtime grants before connecting the API.');
