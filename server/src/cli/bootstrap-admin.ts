import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { hashPassword, PASSWORD_MIN } from '../lib/passwords.js';
import { isEntrypoint } from '../lib/entry.js';

/**
 * Creates the first (or an additional) administrator. There is no public admin
 * sign-up. Provide BOOTSTRAP_ADMIN_EMAIL / _NAME / _PASSWORD in the environment, or
 * pass --email and --name and type the password at the prompt (preferred, so it
 * never lands in shell history). Refuses to overwrite an existing account.
 */
export async function bootstrapAdmin(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const config = loadConfig(env);
  const email = (arg('email') ?? env.BOOTSTRAP_ADMIN_EMAIL ?? '').trim().toLowerCase();
  const name = (arg('name') ?? env.BOOTSTRAP_ADMIN_NAME ?? '').trim();
  let password = env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid --email is required.');
  if (!name) throw new Error('A --name is required.');
  if (!password) {
    if (!process.stdin.isTTY) throw new Error('Set BOOTSTRAP_ADMIN_PASSWORD or run interactively.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    password = await rl.question('Admin password: ');
    rl.close();
  }
  if (password.length < PASSWORD_MIN) throw new Error(`Password must be at least ${PASSWORD_MIN} characters.`);

  const db = createPool(config);
  try {
    const passwordHash = await hashPassword(password);
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO users (email, full_name, role, password_hash) VALUES ($1, $2, 'admin', $3)
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [email, name, passwordHash]
    );
    if (!rows[0]) throw new Error('An account with this email already exists. Nothing was changed.');
    await db.query(
      "INSERT INTO audit_events (actor_id, action, entity, entity_id, meta) VALUES (NULL, 'admin.bootstrapped', 'user', $1, '{}')",
      [String(rows[0].id)]
    );
    console.log(`Administrator created (id ${rows[0].id}). Sign in at the web app.`);
  } finally {
    await db.end();
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  bootstrapAdmin(process.argv.slice(2), process.env).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
