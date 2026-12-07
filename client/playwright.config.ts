import { defineConfig, devices } from '@playwright/test';

// CHROMIUM_PATH / CHROMIUM_ARGS let CI or a sandbox point at a system Chromium.
const executablePath = process.env.CHROMIUM_PATH || undefined;
const args = ['--test-third-party-cookie-phaseout', ...(process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean)];
const supported = [
  { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath, args } } },
  { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  { name: 'webkit', use: { ...devices['Desktop Safari'] } }
];
const selected = new Set((process.env.CAMPUSBUS_TEST_BROWSERS ?? 'chromium').split(',').map((part) => part.trim()));
for (const engine of selected) {
  if (!supported.some((candidate) => candidate.name === engine)) throw new Error('Unknown browser in CAMPUSBUS_TEST_BROWSERS.');
}
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure'
  },
  projects: supported.filter((candidate) => selected.has(candidate.name)),
  webServer: [
    {
      command: 'node --import tsx src/index.ts',
      cwd: '../server',
      url: 'http://127.0.0.1:4000/api/health',
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        NODE_ENV: 'development',
        PORT: '4000',
        DATABASE_URL: DB,
        APP_ORIGINS: 'http://127.0.0.1:5173,http://localhost:5173',
        ALLOW_SIMULATED_GPS: 'true',
        TRACKING_LIVE_MAX_AGE_S: '8',
        TRACKING_STALE_AFTER_S: '20',
        GEOFENCE_DWELL_MS: '2000',
        DEMO_PASSWORD: 'demo-password-change-me',
        LOG_LEVEL: 'warn'
      }
    },
    {
      command: 'npx vite --host 127.0.0.1 --port 5173 --strictPort',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: false,
      timeout: 90_000,
      env: { CAMPUSBUS_API: 'http://127.0.0.1:4000', VITE_SOCKET_URL: 'http://localhost:4000' }
    }
  ]
});
