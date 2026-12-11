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
  await page.getByRole('button',{name:'Use a private invitation instead'}).click();
  await expect(page.getByLabel('College invitation code')).toBeVisible();
  await expect(search).toHaveCount(0);
  await page.getByRole('button',{name:'Search public colleges instead'}).click();
  await expect(search).toBeVisible();
  await expect(select).toHaveValue('');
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
