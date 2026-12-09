-- Expand step: bind socket tickets to the college that issued them, without breaking the previous backend.
--
-- The previous production backend (commit d196249) inserts tickets without college_id. Making the column
-- NOT NULL here would make every ticket insert from that backend fail, so a rollback would stop socket
-- authentication. The column therefore stays nullable in this release.
--
-- Enforcement is in the application: the current backend sets college_id from the authenticated user's
-- row, and redemption requires the ticket's college_id to equal the user's college_id. A NULL college_id
-- never matches, so legacy tickets are rejected. NOT NULL is enforced only by a later contract migration,
-- after the rollback window has closed (see docs/MIGRATION_015.md).
--
-- Tickets live 60 seconds and are single use, so clearing existing rows at cutover loses nothing.
DELETE FROM socket_tickets;
ALTER TABLE socket_tickets ADD COLUMN college_id BIGINT REFERENCES colleges(id) ON DELETE CASCADE;
CREATE INDEX socket_tickets_college_idx ON socket_tickets (college_id);
