import type { Queryable } from '../db.js';

export async function isChatMember(db: Queryable, tripId: number, userId: number): Promise<boolean> {
  const r = await db.query('SELECT 1 FROM chat_members WHERE trip_id = $1 AND user_id = $2', [tripId, userId]);
  return Boolean(r.rowCount);
}

