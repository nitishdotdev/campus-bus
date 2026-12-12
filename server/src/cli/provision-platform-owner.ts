import { sha256 } from '../lib/sessions.js';
import { createPool } from '../db.js';
import { OwnerProvisioningBlocked, provisionPlatformOwner } from '../services/platformOwner.js';

const AUTHORIZED_OWNER_EMAIL_HASH = '2169d7ca8215afceff86b489526109568b7a9685849539b3248b19115f7917b3';
const PRODUCTION_HOST = 'ep-aged-waterfall-bi1y0lfe.c-5.ap-southeast-1.aws.neon.tech';

async function main(env: NodeJS.ProcessEnv) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_REPOSITORY !== 'nitishdotdev/campus-bus' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_ACTOR !== 'nitishdotdev' || env.PROVISION_TRIGGERING_ACTOR !== 'nitishdotdev' ||
      env.PROVISION_CONFIRMED !== 'true') {
    throw new OwnerProvisioningBlocked('This production operation requires an explicitly confirmed dispatch by the repository owner on main.');
  }

  const email = env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  if (sha256(email) !== AUTHORIZED_OWNER_EMAIL_HASH) {
    throw new OwnerProvisioningBlocked('The configured owner email does not match the production authorization.');
  }

  const url = URL.parse(env.PROVISION_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== PRODUCTION_HOST ||
      (url.port && url.port !== '5432') || url.pathname !== '/campusbus' || !url.username || !url.password || url.hash) {
    throw new OwnerProvisioningBlocked('The protected database URL must reference the direct production Neon compute and the campusbus database.');
  }
  // Do not let connection-string parameters override the verified host or the TLS settings.
  url.search = '';
  const operation = env.PROVISION_OPERATION;
  if (operation !== 'provision' && operation !== 'renew-enrollment') throw new OwnerProvisioningBlocked('Select a supported operation.');

  const db = createPool({ databaseUrl: url.toString(), databaseSsl: true });
  try {
    const { rows: [target] } = await db.query<{ db: string; ready: boolean }>(
      "SELECT current_database() AS db, EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '028_driver_assignment_acknowledgement.sql') AS ready"
    );
    if (target?.db !== 'campusbus' || !target.ready) {
      throw new OwnerProvisioningBlocked('The production database must already have migration 028 applied.');
    }
    const outcome = await provisionPlatformOwner(db, {
      email, password: env.SUPER_ADMIN_PASSWORD ?? '',
      enrollmentCode: env.SUPER_ADMIN_ENROLLMENT_CODE ?? '',
      confirmEmail: env.PROVISION_CONFIRM_EMAIL ?? '', collegeSlug: env.PROVISION_COLLEGE_SLUG ?? '',
      confirmCollegeName: env.PROVISION_COLLEGE_NAME ?? '', operation
    });
    console.log({
      created: 'Owner created and one-time enrollment authorized for 15 minutes.',
      'already-provisioned': 'Owner already provisioned. Nothing was changed.',
      'enrollment-renewed': 'Replacement one-time enrollment authorized for 15 minutes.'
    }[outcome]);
  } finally {
    await db.end();
  }
}

void main(process.env).catch((error: unknown) => {
  // Driver errors can contain connection details or SQL values. Only log fixed application messages.
  console.error(error instanceof OwnerProvisioningBlocked ? error.message :
    'Provisioning failed. Verify the production connection, permissions, and schema. No partial provisioning was committed.');
  process.exitCode = 1;
});
