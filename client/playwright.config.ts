import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// A proxy key for this run only, generated fresh. It lets each browser context present its own client address
// through the same trusted path the Vercel proxy uses, so the per-address API limit isolates tests rather than
// counting the whole suite as one visitor. The key is never written to disk and is not a production secret.
process.env.E2E_PROXY_SECRET ??= randomBytes(24).toString('hex');

// CHROMIUM_PATH / CHROMIUM_ARGS let CI or a sandbox point at a system Chromium.
const executablePath = process.env.CHROMIUM_PATH || undefined;
const args = ['--test-third-party-cookie-phaseout', ...(process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean)];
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
  // CI runs each browser as its own job with --project=<name>. Chromium-only launch flags stay on that project.
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath, args } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } }
  ],
  webServer: [
    {
      command: 'npx tsx src/index.ts',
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
        API_PROXY_SECRET: process.env.E2E_PROXY_SECRET,
        // The disposable E2E server exercises the real operator password + MFA flow.
        // The worker enrolls via the API; it never needs the server's encryption key.
        PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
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
