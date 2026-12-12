import { promptHidden } from './prompt-hidden.js';
import { loadConfig } from '../config.js';
import { createPool, withTransaction } from '../db.js';
import { hashPassword, PASSWORD_MIN } from '../lib/passwords.js';
import { createBootstrapAdministrator } from '../services/adminBootstrap.js';
import { isEntrypoint } from '../lib/entry.js';

/**
 * Creates the first (or an additional) administrator. There is no public admin
 * sign-up. Provide BOOTSTRAP_ADMIN_EMAIL / _NAME / _PASSWORD in the environment, or
 * pass --email and --name and type the password at the masked prompt (preferred, so it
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
  const collegeSlug = arg('college-slug') ?? 'existing-campus';
  const collegeName = arg('create-college');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(collegeSlug)) throw new Error('Use a lowercase --college-slug.');
  if (collegeName && !arg('college-slug')) throw new Error('--create-college requires an explicit --college-slug.');
  let password = env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid --email is required.');
  if (!name) throw new Error('A --name is required.');
  if (!password) {
    if (!process.stdin.isTTY) throw new Error('Set BOOTSTRAP_ADMIN_PASSWORD or run interactively.');
    password = await promptHidden('Admin password: ');
  }
  if (password.length < PASSWORD_MIN) throw new Error(`Password must be at least ${PASSWORD_MIN} characters.`);

  const db = createPool(config);
  try {
    const passwordHash = await hashPassword(password);
    const adminId = await withTransaction(db, async (client) => {
      if (collegeName) {
        await client.query('INSERT INTO colleges (slug, name) VALUES ($1, $2)', [collegeSlug, collegeName.trim()]);
      }
      const college = await client.query<{ id: number }>('SELECT id FROM colleges WHERE slug = $1', [collegeSlug]);
      const collegeId = college.rows[0]?.id;
      if (collegeId === undefined) throw new Error('The college does not exist.');
      return createBootstrapAdministrator(client, { email, name, passwordHash, collegeId });
    });
    console.log(`Administrator created (id ${adminId}). Sign in at the web app.`);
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
