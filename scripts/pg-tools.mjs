// Shared helpers for the backup and restore scripts. Plain Node, no shell, so the same
// commands work on Windows (Git Bash or PowerShell), macOS and Linux.
import { spawn } from 'node:child_process';

/** Sets sslmode=verify-full when the environment asks for TLS and the URL does not say so. */
export function connectionString(url, databaseSsl) {
  if (!url) throw new Error('DATABASE_URL is not set.');
  if (!databaseSsl) return url;
  const u = new URL(url);
  u.searchParams.set('sslmode', 'verify-full');
  if (!u.searchParams.has('sslrootcert')) u.searchParams.set('sslrootcert', 'system');
  return u.toString();
}

/** Redacts the password from a connection string for logs. */
export function redact(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<unparseable DATABASE_URL>';
  }
}

export function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', (err) => {
      if (err.code === 'ENOENT') {
        reject(new Error(`${cmd} was not found. Install the PostgreSQL 16 client tools and put them on PATH.`));
      } else {
        reject(err);
      }
    });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with status ${code}.`))));
  });
}

export function capture(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited with status ${code}: ${err.trim()}`))));
  });
}
