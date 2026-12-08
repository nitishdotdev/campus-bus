import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

// Standalone reproduction for the Firefox "Page crashed" regression. It uses no CampusBus services, no
// database, no WebSockets and no network. Each operation runs in its own test.step so the first crashing
// operation is named in the report.

type Mode = 'legacy' | 'standard';
const MODES: Mode[] = ['legacy', 'standard'];
const TAGS = ['wcag2a', 'wcag2aa', 'wcag22aa'];

const SECTION_LABELLEDBY = '<section id="sec" aria-labelledby="t">';

function pageHtml(sectionOpen: string = SECTION_LABELLEDBY): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Firefox axe reproduction</title></head>
<body>
<header><h1>Accessibility diagnostic</h1></header>
<main>
  ${sectionOpen}
    <h2 id="t">Sign in</h2>
    <form>
      <label for="email">Email</label>
      <input id="email" name="email" type="email">
      <label for="pw">Password</label>
      <input id="pw" name="password" type="password">
      <button type="submit">Sign in</button>
    </form>
  </section>
  <div role="region" aria-labelledby="r">
    <h2 id="r">Map controls</h2>
    <button id="zoom-in" type="button"><span aria-hidden="true">+</span><span class="sr-only">Zoom in</span></button>
  </div>
  <button id="violation-button" type="button"></button>
  <img id="violation-image" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
</main>
</body>
</html>`;
}

// Serve the page from a routed URL rather than page.setContent, so page.reload() keeps the same document.
const REPRO_URL = 'http://repro.test/index.html';

async function openPage(page: Page, sectionOpen?: string): Promise<void> {
  const body = pageHtml(sectionOpen);
  await page.route('http://repro.test/**', (route) => route.fulfill({ contentType: 'text/html', body }));
  await page.goto(REPRO_URL);
}

function scan(page: Page, mode: Mode) {
  const builder = new AxeBuilder({ page }).withTags(TAGS);
  return (mode === 'legacy' ? builder.setLegacyMode() : builder).analyze();
}

for (const mode of MODES) {
  test.describe(`axe ${mode} mode`, () => {
    test('control: getByLabel before any scan', async ({ page }) => {
      await openPage(page);
      await test.step('getByLabel count, no scan', async () => {
        await expect(page.getByLabel('Password')).toHaveCount(1);
      });
    });

    test('positive control: scan reports the deliberate violations', async ({ page }) => {
      await openPage(page);
      const results = await test.step(`${mode} axe scan`, () => scan(page, mode));
      const ids = results.violations.map((v) => v.id);
      expect(ids).toContain('button-name');
      expect(ids).toContain('image-alt');
    });

    test('scan, then getByLabel on a section with aria-labelledby', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('getByLabel count after scan', async () => {
        await expect(page.getByLabel('Password')).toHaveCount(1);
      });
    });

    test('scan, then fill through getByLabel', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('getByLabel fill after scan', async () => {
        await page.getByLabel('Password').fill('not-a-real-password');
      });
    });

    test('scan, then getByRole region with a name', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('getByRole region count after scan', async () => {
        await expect(page.getByRole('region', { name: 'Map controls' })).toHaveCount(1);
      });
    });

    test('scan, then getByText (control, non-label locator)', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('getByText count after scan', async () => {
        await expect(page.getByText('Sign in', { exact: true }).first()).toBeVisible();
      });
    });

    test('upstream trigger: read ariaLabelledByElements in page, then getByLabel', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('page.evaluate reads ariaLabelledByElements', async () => {
        await page.evaluate(() => {
          const section = document.getElementById('sec') as (HTMLElement & { ariaLabelledByElements?: Element[] | null }) | null;
          return section?.ariaLabelledByElements?.length ?? 0;
        });
      });
      await test.step('getByLabel count after property read', async () => {
        await expect(page.getByLabel('Password')).toHaveCount(1);
      });
    });

    test('control: reload between scan and lookup', async ({ page }) => {
      await openPage(page);
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('page.reload', () => page.reload());
      await test.step('getByLabel count after reload', async () => {
        await expect(page.getByLabel('Password')).toHaveCount(1);
      });
    });

    test('control: aria-label instead of aria-labelledby', async ({ page }) => {
      await openPage(page, '<section id="sec" aria-label="Sign in">');
      await test.step(`${mode} axe scan`, () => scan(page, mode));
      await test.step('getByLabel count after scan', async () => {
        await expect(page.getByLabel('Password')).toHaveCount(1);
      });
    });

    test('repeated scans in fresh browser contexts', async ({ browser }: { browser: Browser }) => {
      for (let i = 1; i <= 3; i += 1) {
        const context = await browser.newContext();
        const page = await context.newPage();
        try {
          await openPage(page);
          await test.step(`context ${i}: ${mode} axe scan`, () => scan(page, mode));
          await test.step(`context ${i}: getByLabel after scan`, async () => {
            await expect(page.getByLabel('Password')).toHaveCount(1);
          });
        } finally {
          await context.close();
        }
      }
    });
  });
}
