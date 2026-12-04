#!/usr/bin/env node
// Usage: node --env-file-if-exists=.env scripts/db-backup.mjs <file.dump>
// Writes a custom-format dump (compressed, restorable with pg_restore). Never prints the password.
import { existsSync, statSync } from 'node:fs';
import { connectionString, redact, run } from './pg-tools.mjs';

const file = process.argv[2];
if (!file || file.startsWith('--')) {
  console.error('Usage: node scripts/db-backup.mjs <file.dump>');
  process.exit(2);
}
if (existsSync(file)) {
  console.error(`Refusing to overwrite ${file}. Choose a new file name.`);
  process.exit(2);
}
const url = connectionString(process.env.DATABASE_URL, process.env.DATABASE_SSL === 'require');
console.log(`Backing up ${redact(url)} to ${file}`);
await run('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', file, url]);
const bytes = statSync(file).size;
console.log(`Backup written: ${file} (${bytes} bytes).`);
