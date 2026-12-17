import { expect, test } from './support/test';

test('administrator demo keeps fleet controls accessible and navigation inside the workspace', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/admin');
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  const fleet = page.getByRole('region', { name: 'Live Fleet Tracking', exact: true });
  await expect(fleet.getByText('Simulated', { exact: false }).first()).toBeVisible();
  await expect(fleet.getByText('Connected', { exact: true })).toHaveCount(0);
  const inventory = page.locator('.demo-inventory');
  await expect(inventory.getByRole('link', { name: 'Total buses' })).toBeHidden();
  await inventory.locator('summary').click();
  await expect(inventory.getByRole('link', { name: 'Total buses' })).toHaveAttribute('href', '/demo/admin/buses');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const menu = page.getByRole('navigation', { name: 'Administrator navigation' });
  const sidebar = page.locator('.admin-sidebar');
  await expect(sidebar).toBeVisible();
  const bar = await page.locator('.admin-header').boundingBox();
  const panel = await sidebar.boundingBox();
  expect(panel!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
  await menu.getByRole('link', { name: /^Incidents/ }).click();
  await expect(page).toHaveURL(/\/demo\/admin\/alerts$/);
  await expect(page.getByRole('region', { name: 'Demo controls' })).toBeVisible();
});

test('one assignment shortcut keeps the keyboard path inside the demo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/admin');
  const assignment = page.getByRole('navigation', { name: 'Operations shortcuts' })
    .getByRole('link', { name: 'Try a simulated assignment', exact: true });
  await expect(assignment).toHaveAttribute('href', '/demo/admin/assignments#assign');
  await expect(page.locator('a[href$="/assignments#assign"]')).toHaveCount(1);
  await assignment.focus();
  await expect(assignment).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/demo\/admin\/assignments#assign$/);
  await expect(page.getByRole('form', { name: 'Create assignment' })).toBeInViewport();
  await expect(page.getByRole('region', { name: 'Demo controls' })).toBeVisible();
});

test('fleet search opens an idle bus without inventing a GPS marker', async ({ page }) => {
  await page.goto('/demo/admin');
  const fleet = page.getByRole('region', { name: 'Live Fleet Tracking', exact: true });
  const search = fleet.getByRole('searchbox');
  await search.fill('Sunrise Express');
  const bus = fleet.getByRole('link', { name: /Sunrise Express.*CB-05/ });
  await expect(bus).toBeVisible();
  await expect(bus).toHaveAttribute('href', '/demo/admin/buses?bus=5');
  const idleBus = fleet.getByRole('button', { name: 'Inspect bus CB-05: SNE No active trip · Varun Kapoor', exact: true });
  await expect(idleBus.getByText(/^No active trip(?:\s*·|$)/)).toBeVisible();
  await expect(fleet.locator('.fleet-marker-wrap')).toHaveCount(0);
  await fleet.getByLabel('Filter fleet').selectOption('running');
  await expect(fleet.getByText(/No buses match/)).toBeVisible();
  await expect(bus).toHaveCount(0);
  await fleet.getByLabel('Filter fleet').selectOption('all');
  await bus.click();
  await expect(page).toHaveURL(/\/demo\/admin\/buses\?bus=5$/);
  await expect(page.getByRole('button', { name: 'Edit bus CB-05' })).toBeVisible();
});
