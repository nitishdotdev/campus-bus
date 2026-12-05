CREATE TABLE socket_tickets (
  ticket_hash TEXT PRIMARY KEY,
  session_token_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX socket_tickets_expiry_idx ON socket_tickets (expires_at);
CREATE INDEX socket_tickets_session_idx ON socket_tickets (session_token_hash);
