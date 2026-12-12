import { randomBytes } from 'node:crypto';
import { expect, test } from './support/test';
import { createPool } from '../../server/src/db.ts';
import { hashPassword } from '../../server/src/lib/passwords.ts';
import { issueEnrollmentAuthorization } from '../../server/src/lib/platformMfa.ts';
import { base32Decode, stepAt, totpAt } from '../../server/src/lib/totp.ts';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('the Admin form enrolls a granted administrator, challenges the next sign-in and keeps scopes separate', async ({ page, browser }) => {
  const url = new URL(process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/campusbus_e2e') {
    throw new Error('The unified sign-in fixture requires the dedicated local E2E database.');
  }
  const email = `unified-admin-${randomBytes(6).toString('hex')}@campusbus.test`;
  const password = randomBytes(24).toString('base64url');
  const db = createPool({ databaseUrl: url.href, databaseSsl: false });
  let enrollmentCode: string;
  try {
    const { rows: [account] } = await db.query<{ id: number }>(
      `INSERT INTO public.users (college_id, role, full_name, email, password_hash)
       SELECT id, 'admin', 'Unified login fixture', $1, $2 FROM public.colleges WHERE slug = 'existing-campus'
       RETURNING id`,
      [email, await hashPassword(password)]
    );
    if (!account) throw new Error('The isolated fixture college is missing.');
    await db.query('INSERT INTO public.platform_admins (user_id) VALUES ($1)', [account.id]);
    enrollmentCode = (await issueEnrollmentAuthorization(db, account.id, new Date())).token;
  } finally {
    await db.end();
  }

  const path = '/signin?role=admin';
  await page.goto(path);
  await page.getByLabel('Email', { exact: true }).fill(` ${email.toUpperCase()} `);
  await page.getByLabel('Password', { exact: true }).fill('wrong-disposable-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
  await expect(page.getByLabel(/one-time enrollment code/i)).toHaveCount(0);

  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByLabel(/one-time enrollment code/i)).toBeVisible();
  expect((await page.request.get('/api/super-admin/overview')).status()).toBe(401);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel(/one-time enrollment code/i).fill(enrollmentCode);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const key = await page.locator('.sa-secret').textContent();
  if (!key) throw new Error('The authenticator setup key was not shown.');
  const factor = base32Decode(key);
  await page.getByLabel('Code from your app').fill(totpAt(factor, stepAt(Date.now())));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to the dashboard' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I have saved these recovery codes' }).check();
  await page.getByRole('button', { name: 'Continue to the dashboard' }).click();
  await expect(page).toHaveURL(/\/super-admin\/dashboard$/);
  expect((await page.request.get('/api/admin/stats')).status()).toBe(403);

  const separate = await browser.newContext();
  try {
    const next = await separate.newPage();
    await next.goto(path);
    await next.getByLabel('Email', { exact: true }).fill(email);
    await next.getByLabel('Password', { exact: true }).fill(password);
    await next.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(next.getByLabel('Authenticator code', { exact: true })).toBeVisible();
    await expect(next.getByText('Set up your authenticator')).toHaveCount(0);
    expect((await next.request.get('/api/super-admin/overview')).status()).toBe(401);
  } finally {
    await separate.close();
  }
});
