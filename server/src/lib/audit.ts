import { AsyncLocalStorage } from 'node:async_hooks';
import type { Queryable } from '../db.js';

export const auditRequest = new AsyncLocalStorage<string>();

/**
 * Records a platform-level action. It has no college, so college_id is an explicit NULL. The
 * college default (which falls back to the existing campus) is deliberately not used.
 * Callers must never pass secrets, tokens or raw telemetry.
 */
export async function auditPlatform(
  db: Queryable,
  actorId: number | null,
  action: string,
  entity: string,
  entityId: string | number | null,
  meta: Record<string, string | number | boolean | null> = {},
  outcome: 'succeeded' | 'refused' = 'succeeded'
): Promise<void> {
  const requestId = auditRequest.getStore();
  const eventMeta = { ...meta, outcome, ...(requestId ? { requestId } : {}) };
  await db.query(
    'INSERT INTO public.audit_events (actor_id, action, entity, entity_id, meta, college_id) VALUES ($1, $2, $3, $4, $5, NULL)',
    [actorId, action, entity, entityId === null ? null : String(entityId), JSON.stringify(eventMeta)]
  );
}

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
