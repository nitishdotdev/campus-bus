import type { BrowserContext } from '@playwright/test';

// Route design, accessibility and GPS tests do not depend on today's tile-provider
// network. Dedicated tile-failure tests still block tiles to verify the warning.
export async function stubMapTiles(context: BrowserContext): Promise<void> {
  await context.route(/^https:\/\/(?:[a-z]+\.)?tile\.openstreetmap\.org\//, route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>',
  }));
}
