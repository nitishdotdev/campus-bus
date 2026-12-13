import { expect, test } from '@playwright/test';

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
