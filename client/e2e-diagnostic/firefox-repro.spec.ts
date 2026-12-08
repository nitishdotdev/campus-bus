import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Standalone reproduction for the Firefox "Page crashed" failures seen during axe scans.
// It loads its own HTML, blocks every network request and does not use CampusBus services, Leaflet,
// authentication, PostgreSQL or WebSockets. Each step logs a line before it runs, so the last logged line
// before a crash identifies the operation that crashed Firefox.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];
const CONTEXT_RUNS = 5;

const CLEAN_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Firefox diagnostic</title></head>
<body>
  <main>
    <h1 id="page-title">Diagnostic page</h1>
    <form aria-labelledby="page-title" id="sign-in">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="username">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password">
      <button type="submit">Sign in</button>
    </form>
    <div role="region" aria-labelledby="map-title">
      <h2 id="map-title">Map</h2>
      <div class="map-placeholder"></div>
    </div>
  </main>
</body>
</html>`;

// The same page with two deliberate violations: a button without a name and an image without alternative text.
const INJECTED_HTML = CLEAN_HTML.replace(
  '</main>',
  '<button id="control-button"></button><img id="control-image" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">\n  </main>'
);

function log(message: string): void {
  console.log(`[firefox-repro ${new Date().toISOString()}] ${message}`);
}

async function openPage(page: Page, html: string): Promise<void> {
  // Block every http(s) request so the page depends on nothing outside this test.
  await page.route(/^https?:/, (route) => route.abort());
  log('setContent');
  await page.setContent(html);
}

/** Alternates axe scans with accessible locator operations, so each scan runs against a page that has been used. */
async function scanAndOperate(page: Page) {
  log('standard axe scan: before locator operations');
  const standard = await new AxeBuilder({ page }).withTags(TAGS).analyze();

  log('locator operations after standard scan');
  await page.getByRole('textbox', { name: 'Email' }).fill('student@example.test');
  await page.getByLabel('Password').fill('not-a-real-password');
  await expect(page.getByRole('region', { name: 'Map' })).toBeVisible();

  log('legacy axe scan');
  const legacy = await new AxeBuilder({ page }).setLegacyMode().withTags(TAGS).analyze();

  log('locator operations after legacy scan');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  return { standard, legacy };
}

const serious = (violations: Array<{ impact?: string | null }>) =>
  violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');

for (let run = 1; run <= CONTEXT_RUNS; run++) {
  test(`run ${run}: clean page, fresh context, standard and legacy scans`, async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await openPage(page, CLEAN_HTML);
      const { standard, legacy } = await scanAndOperate(page);
      expect(serious(standard.violations).map((v) => v.id)).toEqual([]);
      expect(serious(legacy.violations).map((v) => v.id)).toEqual([]);
    } finally {
      log('closing context');
      await context.close();
    }
  });

  test(`run ${run}: injected violations are still reported, fresh context`, async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await openPage(page, INJECTED_HTML);
      const { standard, legacy } = await scanAndOperate(page);
      for (const results of [standard, legacy]) {
        const ids = results.violations.map((v) => v.id);
        expect(ids).toContain('button-name');
        expect(ids).toContain('image-alt');
      }
    } finally {
      log('closing context');
      await context.close();
    }
  });
}
