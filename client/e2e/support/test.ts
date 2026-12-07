import { test as base } from '@playwright/test';
import { e2eClientHeaders } from './client';

// Specs import from here, so the default page and context also get their own client address.
export * from '@playwright/test';
export const test = base.extend({
  // Playwright requires the object pattern here, even though this fixture needs nothing from the others.
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, use) => {
    await use(e2eClientHeaders());
  }
});
