// Shared helpers for the backup and restore scripts. Plain Node, no shell, so the same
// commands work on Windows (Git Bash or PowerShell), macOS and Linux.
import { spawn } from 'node:child_process';

/** Keep credentials out of child arguments, logs and error messages. */
export function databaseTarget(raw, requireTls) {
  if (!raw) throw new Error('DATABASE_URL is not set.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid database URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
      !url.pathname.slice(1) || /-pooler\./.test(url.hostname) || url.hostname.includes(',')) {
    throw new Error('Use a direct PostgreSQL URL with a single host and database name.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.TENANT_DATABASE_URL;
  delete env.TENANT_DATABASE_URLS;
  delete env.MIGRATION_DATABASE_URL;
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  url.password = '';
  for (const key of url.searchParams.keys()) {
    if (!['sslmode', 'sslrootcert', 'channel_binding', 'application_name', 'connect_timeout'].includes(key)) {
      throw new Error('Unsupported URL option. Use a direct owner connection.');
    }
  }
  if (!local || requireTls) {
    url.searchParams.set('sslmode', 'verify-full');
    if (!url.searchParams.has('sslrootcert')) url.searchParams.set('sslrootcert', 'system');
  }
  return { url: url.href, env, label: url.host + url.pathname };
}

export function assertCampusArchive(listing) {
  const tables = new Set(listing.split('\n').map(line =>
    /^\d+;\s+\d+\s+\d+ TABLE DATA public (\w+) /.exec(line)?.[1]));
  if (!['schema_migrations', 'users', 'buses', 'trips', 'colleges'].every(t => tables.has(t))) {
    throw new Error('Expected a complete CampusBus archive with migration, account and transport data.');
  }
}

export function run(cmd, args, env, output = 'inherit') {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', output, 'inherit'] });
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
