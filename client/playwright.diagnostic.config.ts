import { defineConfig, devices } from '@playwright/test';

// Diagnostic-only configuration for the standalone Firefox reproduction. It has no web servers, no database
// and no global setup, so the only variable is the Playwright and Firefox version under test.
export default defineConfig({
  testDir: './e2e-diagnostic',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '../diagnostic-results/repro-results.json' }]],
  outputDir: '../diagnostic-results/repro-output',
  use: {
    trace: 'retain-on-failure'
  },
  projects: [{ name: 'firefox', use: { ...devices['Desktop Firefox'] } }]
});
