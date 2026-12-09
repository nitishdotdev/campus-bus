# Migration 015: socket tickets bound to a college (expand/contract)

## Status

Migration 015 is the expand step. It adds `socket_tickets.college_id` as a nullable column with a foreign key to `colleges` and an index. It does not enforce NOT NULL.

Before this change, 015 added the column as NOT NULL. The previous production backend (commit `d196249`) inserts tickets without `college_id`, so that version would have made every ticket insert fail after the migration. Rolling back would have stopped socket authentication.

Migration 015 had not been applied to production (001–014 only) when it was edited, so the file was changed in place.

## What the current backend enforces

- Ticket issuance reads `college_id` from the authenticated user's row through the session join. Clients cannot supply it.
- Redemption requires `socket_tickets.college_id = users.college_id`. A NULL `college_id` never matches, so legacy tickets are rejected.
- Expired, reused, invalid, wrong-origin and revoked-session tickets are rejected. Redemption is a single atomic `DELETE ... RETURNING`.

## Rollback to the previous backend

The previous backend keeps working after 015 because its insert does not name the new column. Its tickets have a NULL `college_id`.

Rolling back restores the pre-remediation behaviour: socket tickets are not college-bound. That is the F-2 gap this release closes. Accepting a rollback means accepting that gap until the release is re-applied.

## Legacy tickets at cutover

Tickets issued by the previous backend just before cutover have a NULL `college_id` and will be rejected by the new backend. Migration 015 deletes existing ticket rows, so clients obtain fresh tickets by reconnecting. Tickets live 60 seconds, so the impact is one reconnect.

## Future contract migration (not in this release)

Add a separate migration to enforce `college_id NOT NULL` only when all of the following hold:

1. This release has passed production acceptance.
2. The rollback window has closed, and the previous backend is no longer an approved rollback target.
3. No socket tickets with a NULL `college_id` remain. They expire within 60 seconds, so delete any leftovers first.
4. Every ticket-issuing code path supplies `college_id`.

## Tests

`server/test/rollback-compatibility.test.ts` runs the previous backend's ticket SQL against a disposable database, migrates, and checks the full sequence: pre-remediation issue, migration, previous-backend issue and redeem, new-backend issue and redeem, rejection of NULL and cross-college tickets, rollback, and redeploy. It also covers expiry, reuse, invalid tokens, wrong origin, concurrent redemption and revoked sessions.

The suite is not run against production. Mutation checks confirmed it fails when migration 015 is restored to NOT NULL, and when the college match is removed from redemption.

## Emergency recovery

Neon snapshot `pre-release-d196249` (`snap-damp-night-bi7jon72`, branch `br-polished-hill-bimqq00z`, expires 2027-01-31) is an emergency recovery point. It is not the ordinary rollback path. Restoring it discards data written after the snapshot.
