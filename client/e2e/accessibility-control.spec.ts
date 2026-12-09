import { expect, test, type Page } from './support/test';
import { accessibilityScan } from './support/accessibility';

// Positive control for the accessibility scan. Each page is audited after a deliberate violation is injected, so a
// scan that silently found nothing would fail here. The sign-in page and the live map page are both covered, in
// every browser the suite runs, so the map-page path is proven in Firefox too.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag22aa'];
const PASSWORD = 'demo-password-change-me';

async function signInStudent(page: Page) {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/student$/, { timeout: 20_000 });
}

/** Adds an unnamed button and an image without alternative text, both serious or critical under WCAG 2.2 AA. */
async function injectViolations(page: Page) {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button id="control-button"></button><img id="control-image" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'
    );
  });
}

type AxeViolations = Awaited<ReturnType<ReturnType<typeof accessibilityScan>['analyze']>>['violations'];

// Only string selectors are matched. The injected controls live in the main document, so they always have one.
function nodesFor(violations: AxeViolations, id: string): string[] {
  return violations
    .filter((v) => v.id === id)
    .flatMap((v) => v.nodes.map((n) => n.target.filter((t): t is string => typeof t === 'string').join(' ')));
}

test('the legacy scan reports injected violations on the sign-in page', async ({ page }) => {
  await page.goto('/signin?role=student');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await injectViolations(page);
  const results = await accessibilityScan(page).withTags(TAGS).analyze();
  expect(nodesFor(results.violations, 'button-name').some((t) => t.includes('control-button'))).toBe(true);
  expect(nodesFor(results.violations, 'image-alt').some((t) => t.includes('control-image'))).toBe(true);
});

test('the legacy scan reports injected violations on the live map page', async ({ page }) => {
  await signInStudent(page);
  await page.goto('/student/buses');
  await page.getByRole('link', { name: /View route for Placeholder route A/ }).click({ timeout: 20_000 });
  await expect(page.getByRole('region', { name: /Live map/ })).toBeVisible();
  await page.locator('.leaflet-container').first().waitFor();
  await injectViolations(page);
  const results = await accessibilityScan(page).withTags(TAGS).analyze();
  expect(nodesFor(results.violations, 'button-name').some((t) => t.includes('control-button'))).toBe(true);
  expect(nodesFor(results.violations, 'image-alt').some((t) => t.includes('control-image'))).toBe(true);
});
