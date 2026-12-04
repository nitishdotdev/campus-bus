import type { Queryable } from '../db.js';

/** Records an administrative action. Callers must never pass secrets or raw telemetry. */
export async function audit(
  db: Queryable,
  actorId: number | null,
  action: string,
  entity: string,
  entityId: string | number | null,
  meta: Record<string, unknown> = {}
): Promise<void> {
  await db.query(
    'INSERT INTO audit_events (actor_id, action, entity, entity_id, meta) VALUES ($1, $2, $3, $4, $5)',
    [actorId, action, entity, entityId === null ? null : String(entityId), JSON.stringify(meta)]
  );
}
