import type { Queryable } from '../db.js';

export class BootstrapConflict extends Error {}

/** Creates a college administrator without adopting or editing an existing account. */
export async function createBootstrapAdministrator(
  client: Queryable,
  { email, name, passwordHash, collegeId }: { email: string; name: string; passwordHash: string; collegeId: number }
): Promise<number> {
  const { rows: [admin] } = await client.query<{ id: number }>(
    `INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ($1, $2, 'admin', $3, $4)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, name, passwordHash, collegeId]
  );
  if (!admin) throw new BootstrapConflict('An account with this email already exists. Nothing was changed.');
  await client.query(
    "INSERT INTO audit_events (actor_id, action, entity, entity_id, meta, college_id) VALUES (NULL, 'admin.bootstrapped', 'user', $1, '{}', $2)",
    [String(admin.id), collegeId]
  );
  return admin.id;
}
