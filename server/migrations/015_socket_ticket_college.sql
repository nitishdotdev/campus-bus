-- Bind every socket ticket to the college that issued it. Redemption must match this column against
-- the live user's college, so a ticket can never authenticate into a different tenant.
-- Tickets live 60 seconds and are single use, so clearing existing rows at cutover loses nothing.
DELETE FROM socket_tickets;
ALTER TABLE socket_tickets ADD COLUMN college_id BIGINT REFERENCES colleges(id) ON DELETE CASCADE;
ALTER TABLE socket_tickets ALTER COLUMN college_id SET NOT NULL;
CREATE INDEX socket_tickets_college_idx ON socket_tickets (college_id);
