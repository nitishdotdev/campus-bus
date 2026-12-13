import { expect, test } from './support/test';
import { signIn } from './support/trip';

test('opt-in place lookup picks an endpoint and reverse search preserves the actual pin and a custom name', async ({ page }) => {
  await signIn(page, 'admin', 'admin@campusbus.test');
  await page.route('**/api/admin/route-builder/capabilities', route => route.fulfill({
    json: { autocomplete: true, geocode: true, reverse: true, routing: false }
  }));
  const queries: string[] = [];
  await page.route('**/api/admin/route-builder/geocode', route => {
    queries.push(route.request().postDataJSON().query);
    return route.fulfill({ json: { matches: [{ label: 'Example Library, East Campus', lat: 28.655, lng: 77.415 }] } });
  });
  await page.route('**/api/admin/route-builder/reverse', route => route.fulfill({
    json: { matches: [{ label: 'Depot Road, North', lat: 30, lng: 75 }] }
  }));
  await page.goto('/admin/routes');
  const form = page.getByRole('form', { name: 'Create route' });
  const automatic = form.getByRole('checkbox', { name: 'Search places automatically' });
  await expect(automatic).not.toBeChecked();
  await expect(form.getByText('Adding or moving a pin sends its location to the address provider.')).toBeVisible();
  await automatic.check();
  const first = form.getByRole('group', { name: 'Starting point' });
  const last = form.getByRole('group', { name: 'Ending point' });
  await first.getByLabel('Stop name or place').fill('Example Library');
  expect(queries).toEqual([]);
  await form.getByLabel('Route name').focus();
  await expect(form.locator('.route-pin-start')).toHaveCount(0);
  await first.getByRole('button', { name: /Example Library, East Campus/ }).click();
  expect(queries).toEqual(['Example Library']);
  await expect(form.locator('.route-pin-start')).toHaveText('1');
  await last.getByRole('button', { name: 'Choose on map' }).click();
  const lookup = page.waitForRequest(req => req.url().endsWith('/route-builder/reverse'));
  await form.locator('.live-map').click({ position: { x: 115, y: 110 } });
  const point = (await lookup).postDataJSON();
  await expect(form.locator('.route-pin-end')).toHaveText('2');
  await expect(last.getByLabel('Stop name or place')).toHaveValue('Depot Road');
  await last.getByLabel('Stop name or place').fill('Depot entrance');
  await last.getByRole('button', { name: 'Enter verified coordinates' }).click();
  expect(Number(await last.getByLabel('Latitude').inputValue())).toBe(point.lat);
  expect(Number(await last.getByLabel('Longitude').inputValue())).toBe(point.lng);
  await expect(form.locator('.map-route-schematic')).toHaveCount(1);
});
