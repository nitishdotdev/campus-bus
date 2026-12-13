import { test as base, type Browser, type Request } from '@playwright/test';
import { e2eClientHeaders } from './client';

// Specs import from here, so the default page and context also get their own client address.
export * from '@playwright/test';

/**
 * Map tiles come from an external host. In CI they were fetched from the internet while accessibility scans
 * ran; the Firefox scans that crashed were all on pages with the live map. Every browser context created during
 * a test answers tile requests with a fixed, local, valid PNG, so the page under test does not depend on network
 * timing. The map, its markers and its controls are still rendered and still scanned. Tests that need tile
 * failure (operations.spec) abort tiles on their own page, and page routes take precedence over context routes.
 */
export const TILE_URL = 'https://tile.openstreetmap.org/**';
export function isOsmTileRequest(request: Request): boolean {
  const url = new URL(request.url());
  return url.origin === 'https://tile.openstreetmap.org' && /^\/\d+\/\d+\/\d+\.png$/.test(url.pathname)
    && url.search === '' && request.method() === 'GET' && request.resourceType() === 'image';
}
// A valid 1 x 1 transparent PNG. Leaflet draws tiles at 256 CSS pixels, so the size of the source image is irrelevant.
const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

export const test = base.extend<{ localMapTiles: void }>({
  // Playwright requires the object pattern here, even though this fixture needs nothing from the others.
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, use) => {
    await use(e2eClientHeaders());
  },
  localMapTiles: [
    async ({ browser }, use) => {
      // Patch the browser for this test only, so contexts created by hand inside the test are covered too.
      const target = browser as Browser & { newContext: Browser['newContext'] };
      const original = target.newContext.bind(target);
      target.newContext = async (options) => {
        const context = await original(options);
        await context.route(TILE_URL, (route) => route.fulfill({ contentType: 'image/png', body: TILE_PNG }));
        return context;
      };
      try {
        await use();
      } finally {
        target.newContext = original;
      }
    },
    { auto: true }
  ]
});
