import type { Page } from './test';

/** The coordinates in this helper belong only to the isolated Playwright fixtures. */
export async function enterVerifiedStop(page: Page, group: string, name: string, lat: string, lng: string) {
  const stop = page.getByRole('form', { name: 'Create route' }).getByRole('group', { name: group, exact: true });
  await stop.getByLabel('Stop name or place').fill(name);
  await stop.getByRole('button', { name: 'Enter verified coordinates' }).click();
  await stop.getByLabel('Latitude', { exact: true }).fill(lat);
  await stop.getByLabel('Longitude', { exact: true }).fill(lng);
}
