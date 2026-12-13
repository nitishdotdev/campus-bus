import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';

test('public college search works without a session, with keyboard, and at small phone width', async ({page}) => {
  await page.setViewportSize({width:320,height:740});
  await page.goto('/signup');
  const search = page.getByLabel('Search colleges'), select = page.getByLabel('Your college'), submit = page.getByRole('button',{name:'Create account'});
  await expect(submit).toBeDisabled();
  await search.fill('Existing');
  await expect(select.locator('option[value="existing-campus"]')).toHaveCount(1);
  await search.press('Tab');
  await expect(select).toBeFocused();
  await select.press('ArrowDown');
  await expect(select).toHaveValue('existing-campus');
  await expect(submit).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect((await accessibilityScan(page).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id)).toEqual([]);
  await search.fill('No such fixture');
  await expect(page.getByRole('status')).toContainText('No colleges match');
  await expect(select).toBeDisabled();
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(select).toBeEnabled();
  await expect(submit).toBeDisabled();
  await page.getByLabel('I have an invitation code').check();
  await expect(page.getByLabel('College invitation code')).toBeVisible();
  await expect(search).toHaveCount(0);
  await page.getByLabel('Select my college').check();
  await expect(search).toBeVisible();
  await expect(select).toHaveValue('');
});

test('signup shows inline errors next to each field and focuses the first invalid one', async ({page}) => {
  await page.goto('/signup');
  await page.getByLabel('I have an invitation code').check();
  await page.getByRole('button',{name:'Create account'}).click();
  await expect(page.getByText('Enter your full name.')).toBeVisible();
  await expect(page.getByText('Enter a valid email address.')).toBeVisible();
  await expect(page.getByText('Enter your complete college invitation code.')).toBeVisible();
  await expect(page.getByText('Password must be at least 10 characters.')).toBeVisible();
  await expect(page.getByText('Accept the Terms of Service and Privacy Policy to continue.')).toBeVisible();
  await expect(page.getByLabel('Full name')).toBeFocused();
  await expect(page.getByLabel('Full name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Full name')).toHaveAttribute('aria-describedby', 'fullName-error');
  await expect(page.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
  await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  expect((await accessibilityScan(page).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id)).toEqual([]);
});

test('the joining method cannot change while signup is pending, and the invitation error stays visible when it returns', async ({page}) => {
  await page.route('**/api/auth/signup', async route => {
    await new Promise(resolve => setTimeout(resolve, 800));
    await route.fulfill({status:400,contentType:'application/json',
      body:JSON.stringify({error:{code:'INVALID_INVITATION',message:'This invitation is invalid or has expired.'}})});
  });
  await page.goto('/signup#invitation=' + 'A'.repeat(43));
  await page.getByLabel('Full name').fill('Asha Student');
  await page.getByLabel('Email').fill('asha@gmail.com');
  await page.getByLabel('Password (10+ characters)').fill('correct horse 1');
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole('button',{name:'Create account'}).click();
  await expect(page.getByLabel('Select my college')).toBeDisabled();
  await expect(page.getByLabel('I have an invitation code')).toBeDisabled();
  await expect(page.locator('#invitation-error')).toHaveText('This invitation is invalid or has expired.');
  await expect(page.getByLabel('I have an invitation code')).toBeEnabled();
  await expect(page.getByLabel('Select my college')).toBeEnabled();
});

test('a duplicate email is reported on the email field, not as a generic banner', async ({page}) => {
  await page.route('**/api/auth/signup', route=>route.fulfill({status:409,contentType:'application/json',
    body:JSON.stringify({error:{code:'EMAIL_TAKEN',message:'An account with this email already exists.'}})}));
  await page.goto('/signup#invitation=' + 'A'.repeat(43));
  await page.getByLabel('Full name').fill('Asha Student');
  await page.getByLabel('Email').fill('asha@gmail.com');
  await page.getByLabel('Password (10+ characters)').fill('correct horse 1');
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole('button',{name:'Create account'}).click();
  await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#email-error')).toHaveText('An account with this email already exists.');
  await expect(page.getByLabel('Email')).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('directory failure shows a retry, not a fabricated empty list or automatic enrollment', async ({page}) => {
  await page.route('**/api/auth/student-colleges*',route=>route.fulfill({status:503,contentType:'application/json',
    body:JSON.stringify({error:{code:'BACKEND_UNAVAILABLE',message:'The directory is unavailable.'}})}));
  await page.goto('/signup');
  await expect(page.getByRole('alert')).toContainText('directory is unavailable');
  await expect(page.getByText('No colleges match.', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Create account'})).toBeDisabled();
  await page.unroute('**/api/auth/student-colleges*');
  await page.getByRole('button',{name:'Retry college search'}).click();
  await expect(page.getByLabel('Your college').locator('option[value="existing-campus"]')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a closed public directory explains the invitation path and focuses its field', async ({page}) => {
  // An empty successful response represents no active, opted-in colleges.
  await page.route('**/api/auth/student-colleges*', route => route.fulfill({json: {items: [], next: null}}));
  // Only seed the invitation in the reset, loopback E2E database. The browser submits to the real signup API.
  const url = new URL(process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/campusbus_e2e') {
    throw new Error('Invitation fixtures require the dedicated loopback campusbus_e2e database.');
  }
  const email = 'invited-' + randomUUID() + '@gmail.com';
  const code = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(code).digest('hex');
  const db = new pg.Client({connectionString: url.href});
  await db.connect();
  try {
    const result = await db.query(
      `INSERT INTO public.student_invitations (token_hash, college_id, email, created_by)
       SELECT $1, college_id, $2, id FROM public.users WHERE email = 'admin@campusbus.test'`, [tokenHash, email]);
    expect(result.rowCount).toBe(1);
    await page.goto('/signup?utm_source=instagram&utm_medium=social&utm_campaign=public-launch-2026-12&utm_content=story&utm_term=bus-tracking');
    await expect(page.getByRole('status')).toContainText('No colleges are currently open for public signup.');
    await expect(page.getByLabel('Your college')).toBeDisabled();
    await expect(page.getByRole('button', {name: 'Create account'})).toBeDisabled();
    await expect(page.getByRole('link', {name: /college onboarding/})).toHaveAttribute('href', '/contact');
    const useInvitation = page.getByRole('button', {name: 'Use an invitation code'});
    await useInvitation.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('I have an invitation code')).toBeChecked();
    await expect(page.getByLabel('College invitation code')).toBeFocused();
    await expect(page.getByLabel('Your college')).toHaveCount(0);
    await page.getByLabel('Full name').fill('Invited Test Student');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('College invitation code').fill(code);
    await page.getByLabel('Password (10+ characters)').fill(randomBytes(24).toString('base64url'));
    await page.getByLabel(/I agree to the/).check();
    const signupResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/auth/signup' && response.request().method() === 'POST');
    await page.getByRole('button', {name: 'Create account'}).click();
    const response = await signupResponse;
    expect(response.status()).toBe(201);
    expect(new URL(response.url()).search).toBe('');
    expect(Object.keys(response.request().postDataJSON() as Record<string, unknown>)
      .filter(key => key.startsWith('utm_'))).toEqual([]);
    await expect(page).toHaveURL(/\/student$/);
    const enrolled = await db.query(
      'SELECT student_enrollment_method FROM public.users WHERE email = $1', [email]);
    expect(enrolled.rows).toEqual([{student_enrollment_method: 'invitation'}]);
    expect((await db.query('SELECT 1 FROM public.student_invitations WHERE token_hash = $1', [tokenHash])).rowCount).toBe(0);
  } finally {
    await db.end();
  }
});

test('network failure with an online browser does not claim offline or no colleges', async ({ page }) => {
  await page.route('**/api/auth/student-colleges*', route => route.abort('failed'));
  await page.goto('/signup');
  await expect(page.getByRole('alert')).toContainText('Could not reach CampusBus');
  await page.unroute('**/api/auth/student-colleges*');
  await page.getByRole('button', { name: 'Retry college search' }).click();
  await expect(page.getByLabel('Your college')).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});


test('a malformed directory response cannot be mistaken for displayed colleges', async ({ page }) => {
  await page.route('**/api/auth/student-colleges*', route => route.fulfill({json: {items: [null], next: null}}));
  await page.goto('/signup');
  await expect(page.getByRole('alert')).toContainText('Colleges could not be loaded.');
  await expect(page.getByLabel('Your college')).toBeDisabled();
  await expect(page.getByRole('button', {name: 'Create account'})).toBeDisabled();
  await expect(page.getByText(/No colleges/)).toHaveCount(0);
  await page.unroute('**/api/auth/student-colleges*');
  await page.getByRole('button', {name: 'Retry college search'}).click();
  await expect(page.getByLabel('Your college').locator('option[value="existing-campus"]')).toHaveCount(1);
});

test('college selection works in browsers without AbortSignal.any or timeout', async ({page}) => {
  await page.addInitScript(() => {
    for (const method of ['any', 'timeout']) {
      Object.defineProperty(AbortSignal, method, { configurable: true, value: undefined });
    }
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/signup');
  const select = page.getByLabel('Your college');
  await expect(select.locator('option[value="existing-campus"]')).toHaveCount(1);
  await select.selectOption('existing-campus');
  await expect(select).toHaveValue('existing-campus');
  await expect(page.getByRole('button', {name:'Create account'})).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByLabel('Search colleges').fill('Existing');
  await expect(select.locator('option[value="existing-campus"]')).toHaveCount(1);
});
