import { defineConfig, devices } from '@playwright/test';

// Standalone configuration for the Firefox reproduction. It starts no web servers, needs no database and
// runs no global setup, so a crash here cannot depend on CampusBus services.
export default defineConfig({
  testDir: '.',
  testMatch: /firefox-repro\.spec\.ts$/,
  outputDir: '../test-results/repro',
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: process.env.PLAYWRIGHT_JSON_OUTPUT_NAME ?? '../test-results/repro.json' }]],
  use: { trace: 'retain-on-failure' },
  projects: [{ name: 'firefox', use: { ...devices['Desktop Firefox'] } }]
});
