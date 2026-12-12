import { withTransaction, type Db } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { hashPassword, PASSWORD_MAX, verifyPassword } from '../lib/passwords.js';
import { hasVerifiedFactor, issueEnrollmentAuthorization } from '../lib/platformMfa.js';
import { sha256 } from '../lib/sessions.js';
import { BootstrapConflict, createBootstrapAdministrator } from './adminBootstrap.js';
import { grantPlatformAccess, GRANT_LOCK_KEY } from './platformGrants.js';

const OWNER_NAME = 'Nitish Kumar Singh';
const PROVISIONED = 'platform_owner.provisioned';

export class OwnerProvisioningBlocked extends Error {}

export async function provisionPlatformOwner(db: Db, input: {
  email: string;
  confirmEmail: string;
  collegeSlug: string;
  confirmCollegeName: string;
  password: string;
  enrollmentCode: string;
  operation: 'provision' | 'renew-enrollment';
}): Promise<'created' | 'already-provisioned' | 'enrollment-renewed'> {
  const email = input.email.trim().toLowerCase();
  const [local, domain] = email.split('@');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email !== input.confirmEmail.trim().toLowerCase()) {
    throw new OwnerProvisioningBlocked('The configured email and confirmation must both identify the authorized owner.');
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.collegeSlug) || !input.confirmCollegeName.trim()) {
    throw new OwnerProvisioningBlocked('Enter the exact existing college slug and confirm its displayed name.');
  }
  if (input.password.length < 16 || input.password.length > PASSWORD_MAX) {
    throw new OwnerProvisioningBlocked('The workflow password must be between 16 and 128 characters.');
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.enrollmentCode) || input.enrollmentCode === input.password) {
    throw new OwnerProvisioningBlocked('Set a separate random 43-character enrollment secret.');
  }
  return withTransaction(db, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GRANT_LOCK_KEY]);
    const { rows: [college] } = await client.query<{ id: number; name: string; status: string }>(
      'SELECT id, name, status FROM colleges WHERE slug = $1 FOR SHARE', [input.collegeSlug]
    );
    if (!college || college.status !== 'active' || college.name !== input.confirmCollegeName.trim()) {
      throw new OwnerProvisioningBlocked('The active college did not match the confirmed slug and name.');
    }

    // Gmail treats dot variations, plus tags and googlemail.com as the same mailbox. Never adopt an alias account.
    const gmailAlias = domain === 'gmail.com' || domain === 'googlemail.com'
      ? local!.split('+')[0]!.replaceAll('.', '')
      : null;
    const { rows: accounts } = await client.query<{
      id: number; email: string; college_id: number; role: string; status: string; password_hash: string; must_change_password: boolean;
    }>(`SELECT id, email, college_id, role, status, password_hash, must_change_password FROM users
         WHERE lower(btrim(email)) = $1 OR (
           split_part(lower(btrim(email)), '@', 2) IN ('gmail.com', 'googlemail.com')
           AND replace(split_part(split_part(lower(btrim(email)), '@', 1), '+', 1), '.', '') = $2
         ) FOR UPDATE`, [email, gmailAlias]);
    const { rows: [marker] } = await client.query<{ entity_id: string; college: string }>(
      "SELECT entity_id, meta->>'collegeId' AS college FROM audit_events WHERE action = $1 AND entity = 'user' LIMIT 1", [PROVISIONED]
    );

    if (marker || accounts.length) {
      const account = accounts[0];
      if (accounts.length !== 1 || !account || account.email !== email ||
          String(account.id) !== marker?.entity_id || account.college_id !== college.id || marker.college !== String(college.id) ||
          account.status !== 'active' || account.role !== 'admin' || account.must_change_password) {
        throw new OwnerProvisioningBlocked('An existing account or provisioning record conflicts with this request. No privileges were changed.');
      }
      const grant = await client.query('SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL', [account.id]);
      if (!grant.rowCount) throw new OwnerProvisioningBlocked('The original platform grant is no longer active.');
      if (input.operation === 'provision') return 'already-provisioned';

      if (!(await verifyPassword(input.password, account.password_hash))) {
        throw new OwnerProvisioningBlocked('The current owner password could not be verified.');
      }
      const { rows: [previous] } = await client.query<{ live: boolean; repeated: boolean; completed: boolean }>(
        `SELECT
           EXISTS (SELECT 1 FROM platform_enrollment_authorizations WHERE user_id = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()) AS live,
           EXISTS (SELECT 1 FROM platform_enrollment_authorizations WHERE user_id = $1 AND token_hash = $2) AS repeated,
           EXISTS (SELECT 1 FROM audit_events WHERE entity = 'user' AND entity_id = $3 AND action = 'platform.mfa_enrolled') AS completed`,
        [account.id, sha256(input.enrollmentCode), String(account.id)]
      );
      if (previous?.completed || await hasVerifiedFactor(client, account.id)) {
        throw new OwnerProvisioningBlocked('Initial enrollment already completed. Use the established authenticator or recovery procedures.');
      }
      if (previous?.live || previous?.repeated) {
        throw new OwnerProvisioningBlocked('Wait for the existing authorization to expire and use a new enrollment secret.');
      }
      const authorization = await issueEnrollmentAuthorization(client, account.id, new Date(), input.enrollmentCode);
      await auditPlatform(client, null, 'platform_admin.enrollment_authorized', 'user', account.id, {
        operator: 'owner_workflow', expiresAt: authorization.expiresAt.toISOString()
      });
      return 'enrollment-renewed';
    }

    if (input.operation !== 'provision') throw new OwnerProvisioningBlocked('Initial provisioning has not been completed.');
    try {
      const userId = await createBootstrapAdministrator(client, {
        email, name: OWNER_NAME, collegeId: college.id, passwordHash: await hashPassword(input.password)
      });
      await grantPlatformAccess(client, userId, 'owner_workflow');
      const authorization = await issueEnrollmentAuthorization(client, userId, new Date(), input.enrollmentCode);
      await auditPlatform(client, null, 'platform_admin.enrollment_authorized', 'user', userId, {
        operator: 'owner_workflow', expiresAt: authorization.expiresAt.toISOString()
      });
      await auditPlatform(client, null, PROVISIONED, 'user', userId, { collegeId: college.id });
    } catch (error) {
      if (error instanceof BootstrapConflict) throw new OwnerProvisioningBlocked(error.message);
      throw error;
    }
    return 'created';
  });
}
