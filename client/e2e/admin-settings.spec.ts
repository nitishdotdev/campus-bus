import { randomUUID } from 'node:crypto';
import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { apiCall, signIn } from './support/trip';

type Settings = { name: string; transportEmail: string | null; chatRetentionDays: number };
const read = (json: unknown) => (json as { campus: Settings }).campus;

test.beforeEach(async ({ page }) => {
  await signIn(page, 'admin', 'admin@campusbus.test');
  await page.goto('/admin/users');
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
});

test('college Users and Settings expose supported controls on mobile and desktop', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Invite student' })).toBeVisible();
  await expect(page.getByText('Read-only in this dashboard').first()).toBeVisible();
  await expect(page.getByText(/revoke all sessions|create administrator/i)).toHaveCount(0);
  await page.goto('/admin/settings');
  await expect(page.getByLabel('College name')).not.toHaveValue('');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(page.getByRole('link', { name: 'Change password' })).toHaveAttribute('href', '/account/password');
    await expect(page.getByRole('button', { name: 'Dark theme' })).toBeVisible();
    await expect(page.getByText(/Asia\/Kolkata/).first()).toBeVisible();
    await expect(page.getByText(/two-factor sign-in/i)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  const scan = await accessibilityScan(page).include('form[aria-label="College transport settings"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(scan.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => v.id)).toEqual([]);
});

test('saving only edited fields preserves concurrent changes and canonical values after reload', async ({ page }) => {
  await page.goto('/admin/settings');
  const form = page.getByRole('form', { name: 'College transport settings' });
  const save = form.getByRole('button', { name: 'Save college settings' });
  const original = read((await apiCall(page, 'GET', '/api/campus')).json);
  const name = 'Fixture ' + randomUUID().slice(0, 8);
  try {
    await expect(save).toBeDisabled();
    const otherDays = original.chatRetentionDays === 60 ? 61 : 60;
    expect((await apiCall(page, 'PATCH', '/api/admin/campus', { chatRetentionDays: otherDays })).status).toBe(200);
    await form.getByLabel('College name').fill('   ');
    await save.click();
    expect(await form.evaluate((f: HTMLFormElement) => f.checkValidity())).toBe(false);
    await form.getByLabel('College name').fill('  ' + name + '  ');
    await form.getByLabel('Transport contact email').fill('Desk@Example.Test');
    const posted = page.waitForResponse((r) => r.url().endsWith('/api/admin/campus') && r.request().method() === 'PATCH');
    await save.click();
    const response = await posted;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({ name, transportEmail: 'desk@example.test' });
    await expect(page.getByText('College settings saved.')).toBeVisible();
    await expect(form.getByLabel('College name')).toHaveValue(name);
    await expect(form.getByLabel('Transport contact email')).toHaveValue('desk@example.test');
    await expect(form.getByLabel('Chat message retention (days)')).toHaveValue(String(otherDays));
    await expect(save).toBeDisabled();
    await page.reload();
    await expect(form.getByLabel('College name')).toHaveValue(name);
    await expect(form.getByLabel('Chat message retention (days)')).toHaveValue(String(otherDays));
    await form.getByLabel('Transport contact email').fill('');
    await save.click();
    await expect(page.getByText('College settings saved.')).toBeVisible();
    expect(read((await apiCall(page, 'GET', '/api/campus')).json).transportEmail).toBeNull();
  } finally {
    expect((await apiCall(page, 'PATCH', '/api/admin/campus', original)).status).toBe(200);
  }
});

test('failed reads retry; failed saves preserve the draft and duplicate submissions wait for one confirmation', async ({ page }) => {
  await page.route('**/api/campus', (route) => route.fulfill({ status: 503, body: 'Unavailable' }));
  await page.goto('/admin/settings');
  const panel = page.getByRole('region', { name: 'College transport', exact: true });
  await expect(panel.getByRole('alert')).toContainText('temporarily unavailable');
  await expect(panel.getByRole('form')).toHaveCount(0);
  await page.unroute('**/api/campus'); // Release all initial reads, including development StrictMode's remount.
  await panel.getByRole('button', { name: 'Retry loading settings' }).click();
  const form = panel.getByRole('form');
  await expect(form.getByLabel('College name')).not.toHaveValue('');
  const original = read((await apiCall(page, 'GET', '/api/campus')).json);
  const name = 'Retry ' + randomUUID().slice(0, 8);
  let attempts = 0;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/admin/campus', async (route) => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, body: 'Try again' });
    await paused;
    await route.continue();
  });
  try {
    await form.getByLabel('College name').fill(name);
    await form.getByRole('button', { name: 'Save college settings' }).click();
    await expect(panel.getByRole('alert')).toContainText('temporarily unavailable');
    await expect(form.getByLabel('College name')).toHaveValue(name);
    expect(read((await apiCall(page, 'GET', '/api/campus')).json)).toEqual(original);
    const second = page.waitForRequest((r) => r.url().endsWith('/api/admin/campus') && r.method() === 'PATCH');
    await form.evaluate((f: HTMLFormElement) => { f.requestSubmit(); f.requestSubmit(); });
    await second;
    await expect(form.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(panel.getByText('College settings saved.')).toHaveCount(0);
    release();
    await expect(panel.getByRole('status')).toHaveText('College settings saved.');
    expect(attempts).toBe(2);
  } finally {
    release();
    await page.unroute('**/api/admin/campus');
    expect((await apiCall(page, 'PATCH', '/api/admin/campus', original)).status).toBe(200);
  }
});
