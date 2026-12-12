import type { Queryable } from '../db.js';
import { withTransaction } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { fail } from '../lib/http.js';
import { sha256 } from '../lib/sessions.js';

export const DIRECTORY_PAGE_SIZE = 25;

export async function publicColleges(db: Queryable, q: string, after: string) {
  // Literal substring matching: punctuation is data, never a wildcard. The slug is unique and immutable.
  const { rows } = await db.query<{ slug: string; name: string }>(
    `SELECT slug, name FROM colleges
      WHERE status = 'active' AND public_student_enrollment AND slug > $2
        AND (strpos(lower(name),lower($1)) > 0 OR strpos(lower(slug),lower($1)) > 0)
      ORDER BY slug LIMIT $3`, [q, after, DIRECTORY_PAGE_SIZE + 1]
  );
  const items = rows.slice(0, DIRECTORY_PAGE_SIZE);
  return { items, next: rows.length > items.length ? items[items.length - 1]!.slug : null };
}

/** Called by signup in the same transaction as the user and session. The shared college lock serializes
 * it with opt-out and suspension. The selected slug is a request, never an ownership/authorization claim. */
export async function signupCollege(db: Queryable, body: { collegeSlug?: string; invitation?: string; email: string }, production: boolean) {
  const unavailable = () => fail(400, 'COLLEGE_UNAVAILABLE', 'This college is not available for public sign-up. Choose another or contact your transport office.');
  if (body.collegeSlug) {
    const { rows } = await db.query<{ id: number }>(
      "SELECT id FROM colleges WHERE slug = $1 AND status = 'active' AND public_student_enrollment FOR SHARE", [body.collegeSlug]
    );
    if (!rows[0]) throw unavailable();
    return { collegeId: rows[0].id, method: 'self_declared' };
  }
  if (body.invitation) {
    const invalid = () => fail(400, 'INVALID_INVITATION', 'This invitation is invalid or has expired.');
    const { rows } = await db.query<{ college_id: number }>(
      'DELETE FROM student_invitations WHERE token_hash = $1 AND email = $2 AND expires_at > now() RETURNING college_id',
      [sha256(body.invitation), body.email]
    );
    if (!rows[0]) throw invalid();
    const college = await db.query("SELECT id FROM colleges WHERE id = $1 AND status = 'active' FOR SHARE", [rows[0].college_id]);
    if (!college.rowCount) throw invalid(); // transaction rollback also restores the unused invitation
    return { collegeId: rows[0].college_id, method: 'invitation' };
  }
  if (production) throw fail(400, 'INVITATION_REQUIRED', 'Select a college accepting public sign-ups or use a college invitation.');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM colleges WHERE id = campus_tenant.write_college_id() AND status = 'active' FOR SHARE");
  if (!rows[0]) throw unavailable();
  return { collegeId: rows[0].id, method: null }; // Existing development/test signup only; never used in production.
}

export async function setPublicEnrollment(db: Queryable, collegeId: number, enabled: boolean, actorId: number) {
  return withTransaction(db, async (c) => {
    const { rows: [college] } = await c.query<{ status: string; public_student_enrollment: boolean }>(
      'SELECT status, public_student_enrollment FROM colleges WHERE id = $1 FOR UPDATE', [collegeId]
    );
    if (!college) throw fail(404, 'NOT_FOUND', 'College not found.');
    if (enabled && college.status !== 'active') throw fail(409, 'COLLEGE_NOT_ACTIVE', 'Only an active college can accept public student sign-ups.');
    if (enabled === college.public_student_enrollment) return;
    await c.query('UPDATE colleges SET public_student_enrollment = $2 WHERE id = $1', [collegeId, enabled]);
    await auditPlatform(c, actorId, enabled ? 'college.public_enrollment_enabled' : 'college.public_enrollment_disabled', 'college', collegeId, { from: !enabled, to: enabled });
  });
}
