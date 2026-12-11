import type { Queryable } from '../db.js';
import { randomToken, sha256, type SessionRecord } from './sessions.js';

export function validSocketTicket(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function issueSocketTicket(db: Queryable, sessionHash: string, origin: string): Promise<string | null> {
  const ticket = randomToken();
  const result = await db.query(
    `INSERT INTO socket_tickets (ticket_hash, session_token_hash, origin, expires_at, college_id)
     SELECT $1, s.token_hash, $3, LEAST(s.expires_at, now() + interval '60 seconds'), u.college_id
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
       AND u.status = 'active' AND NOT u.must_change_password`,
    [sha256(ticket), sessionHash, origin]
  );
  return result.rowCount === 1 ? ticket : null;
}

interface TicketSession {
  token_hash: string;
  user_id: number;
  college_id: number;
  role: SessionRecord['role'];
  expires_at: Date;
}

export async function consumeSocketTicket(db: Queryable, ticket: string, origin: string): Promise<TicketSession | undefined> {
  // Concurrent consumers compete for the same row. Only its successful deletion can authenticate.
  const result = await db.query<TicketSession>(
    `DELETE FROM socket_tickets t
     USING sessions s, users u, colleges c
     WHERE t.ticket_hash = $1 AND t.origin = $2 AND t.expires_at > now()
       AND t.session_token_hash = s.token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
       AND s.user_id = u.id AND u.status = 'active' AND NOT u.must_change_password
       AND t.college_id = u.college_id
       AND c.id = u.college_id AND c.status = 'active'
     RETURNING s.token_hash, s.user_id, u.college_id, u.role, s.expires_at`,
    [sha256(ticket), origin]
  );
  return result.rows[0];
}
