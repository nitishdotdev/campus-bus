import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { accessibilityScan } from './support/accessibility';
import { expect, test } from './support/test';
import { signIn } from './support/trip';

async function adminWithUnassignedBus(): Promise<string> {
  const url = new URL(process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/campusbus_e2e') {
    throw new Error('Overview fixtures require the isolated loopback E2E database.');
  }
  const db = new pg.Client({ connectionString: url.href });
  const slug = `overview-${randomUUID().slice(0, 8)}`;
  const email = `${slug}@campusbus.test`;
  await db.connect();
  try {
    await db.query('BEGIN');
    const college = await db.query<{ id: number }>('INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING id',
      [slug, 'Overview fixture college']);
    const id = college.rows[0]!.id;
    const admin = await db.query(`INSERT INTO users (college_id, email, full_name, role, password_hash)
      SELECT $1, $2, 'Overview fixture admin', 'admin', password_hash FROM users WHERE email = 'admin@campusbus.test'`, [id, email]);
    if (admin.rowCount !== 1) throw new Error('Overview admin fixture could not be created');
    await db.query('INSERT INTO buses (college_id, code, capacity) VALUES ($1, $2, 30)', [id, 'OVERVIEW-01']);
    await db.query('COMMIT');
    return email;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

test('phone overview keeps fleet setup guidance and compact, keyboard-accessible campus totals', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'admin', await adminWithUnassignedBus());
  const totals = page.getByLabel('Campus totals');
  const activeTrips = totals.getByRole('link', { name: 'Active trips' });
  const setup = page.getByRole('region', { name: 'Fleet setup' });
  const live = page.getByRole('heading', { name: 'Live Fleet Tracking' });
  await expect(totals.getByText('Loading…')).toHaveCount(0);
  await expect(totals.getByRole('link')).toHaveCount(5);
  await expect(setup.getByText(/without an active assignment/)).toBeVisible();
  const assignment = page.getByRole('navigation', { name: 'Operations shortcuts' })
    .getByRole('link', { name: 'New assignment', exact: true });
  await expect(assignment).toHaveAttribute('href', '/admin/assignments#assign');
  await expect(page.locator('a[href="/admin/assignments#assign"]')).toHaveCount(1);
  await expect(live).toBeVisible();

  const bounds = await totals.boundingBox();
  const target = await activeTrips.boundingBox();
  expect(bounds?.height).toBeLessThan(250);
  expect(target?.height).toBeGreaterThanOrEqual(44);
  expect((await live.boundingBox())?.y).toBeLessThan(1_000);
  const audit = await accessibilityScan(page).include('.admin-stats').include('.admin-operations-summary')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(audit.violations.filter(({ impact }) => impact === 'critical' || impact === 'serious').map(({ id }) => id)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);

  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  await totals.getByRole('link', { name: 'Total buses' }).focus();
  await page.keyboard.press('Tab');
  await expect(activeTrips).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/admin\/trips$/);
});

test('dragging the demo fleet map pauses following without clearing the selected bus', async ({ page }) => {
  await page.goto('/demo/admin');
  const bus = page.getByRole('button', { name: 'Select bus Campus Express SNE', exact: true });
  await bus.click();
  const follow = page.getByRole('button', { name: 'Follow CB-01', exact: true });
  const following = page.getByRole('button', { name: 'Stop following CB-01', exact: true });
  await follow.click();
  await expect(following).toHaveAttribute('aria-pressed', 'true');
  const map = page.getByRole('region', { name: 'Live fleet map of campus buses and routes' });
  await map.scrollIntoViewIfNeeded();
  const area = (await map.boundingBox())!;
  await page.mouse.move(area.x + area.width * 0.30, area.y + area.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.48, area.y + area.height * 0.75, { steps: 6 });
  await page.mouse.up();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await expect(bus).toHaveAttribute('aria-pressed', 'true');
});
