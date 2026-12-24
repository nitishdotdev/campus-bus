#!/usr/bin/env node
// Usage: node --env-file-if-exists=.env scripts/db-backup.mjs <file.dump>
// Writes a custom-format dump (compressed, restorable with pg_restore). Never prints the password.
import { closeSync, openSync, statSync, unlinkSync } from 'node:fs';
import { databaseTarget, run } from './pg-tools.mjs';

const file = process.argv[2];
if (!file || file.startsWith('--')) {
  console.error('Usage: node scripts/db-backup.mjs <file.dump>');
  process.exit(2);
}
const { url, env, label } = databaseTarget(process.env.DATABASE_URL, process.env.DATABASE_SSL === 'require');
console.log(`Backing up ${label} to ${file}`);
// Exclusive creation also rejects dangling symlinks. pg_dump writes to the
// already-open file so no other process can substitute a destination.
const fd = openSync(file, 'wx', 0o600);
try {
  try {
    await run('pg_dump', ['--format=custom', '--no-owner', '--no-acl', url], env, fd);
  } finally {
    closeSync(fd);
  }
} catch (error) {
  unlinkSync(file);
  throw error;
}
const bytes = statSync(file).size;
console.log(`Backup written: ${file} (${bytes} bytes).`);
