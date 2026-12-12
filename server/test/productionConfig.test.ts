import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

/** Production must refuse to start with any setting that weakens a security control. */

const SECRET = 'p'.repeat(40);
const good = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:pass@db.example.neon.tech/campusbus?sslmode=require',
  DATABASE_SSL: 'require',
  APP_ORIGINS: 'https://campusbus.example',
  API_PROXY_SECRET: SECRET, PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
  COOKIE_SECURE: 'true'
};

describe('production configuration', () => {
  it('accepts a complete production configuration', () => {
    expect(() => loadConfig(good)).not.toThrow();
  });

  it.each([
    ['API_PROXY_SECRET', { API_PROXY_SECRET: undefined }, 'API_PROXY_SECRET must be set'],
    ['DEMO_PASSWORD', { DEMO_PASSWORD: 'demo-password-1' }, 'DEMO_PASSWORD must be unset'],
    ['ALLOW_SIMULATED_GPS', { ALLOW_SIMULATED_GPS: 'true' }, 'ALLOW_SIMULATED_GPS must be false'],
    ['plain-HTTP origin', { APP_ORIGINS: 'http://campusbus.example' }, 'must use https'],
    ['remote database without SSL', { DATABASE_SSL: 'disable' }, 'DATABASE_SSL must be "require"']
  ])('refuses to start with %s', (_label, override, message) => {
    const env = { ...good, ...override } as Record<string, string | undefined>;
    expect(() => loadConfig(env as NodeJS.ProcessEnv)).toThrow(message);
  });
});
