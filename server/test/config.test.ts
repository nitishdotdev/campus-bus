import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { createPool } from '../src/db.js';
import { loadConfig } from '../src/config.js';

const LOCAL_DB = 'postgres://postgres:postgres@127.0.0.1:5432/campusbus';
const NEON_DB = 'postgres://user:secret@ep-example-123.eu-central-1.aws.neon.tech/campusbus?sslmode=require';

const prod = (extra: Record<string, string> = {}) => ({
  NODE_ENV: 'production',
  DATABASE_URL: NEON_DB,
  DATABASE_SSL: 'require',
  COOKIE_SECURE: 'true',
  API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
  APP_ORIGINS: 'https://campus-bus.example.com',
  ...extra
});

describe('development configuration', () => {
  it('starts with no demo password and no simulation by default', () => {
    const c = loadConfig({ DATABASE_URL: LOCAL_DB });
    expect(c.demoPassword).toBeUndefined();
    expect(c.simulatedGpsAllowed).toBe(false);
  });

  it('reads an explicit demo password for the development seed', () => {
    expect(loadConfig({ DATABASE_URL: LOCAL_DB, DEMO_PASSWORD: 'long-enough-1' }).demoPassword).toBe('long-enough-1');
  });

  it('treats an empty DEMO_PASSWORD as unset, as in .env.example', () => {
    expect(loadConfig({ DATABASE_URL: LOCAL_DB, DEMO_PASSWORD: '' }).demoPassword).toBeUndefined();
  });

  it('rejects a demo password shorter than ten characters', () => {
    expect(() => loadConfig({ DATABASE_URL: LOCAL_DB, DEMO_PASSWORD: 'short' })).toThrow(/DEMO_PASSWORD/);
  });
});

describe('production configuration fails closed', () => {
  it('accepts a complete Neon-backed HTTPS configuration', () => {
    const c = loadConfig(prod());
    expect(c.env).toBe('production');
    expect(c.databaseSsl).toBe(true);
    expect(c.appOrigins).toEqual(['https://campus-bus.example.com']);
  });

  it('keeps database certificate verification enabled even with weaker URL options', async () => {
    const config = loadConfig(prod({ DATABASE_URL: NEON_DB + '&uselibpqcompat=true' }));
    const pool = createPool(config);
    try {
      const client = new pg.Client(pool.options);
      expect(client.ssl).toEqual({ rejectUnauthorized: true });
    } finally {
      await pool.end();
    }
  });

  it('refuses a remote database without TLS', () => {
    expect(() => loadConfig(prod({ DATABASE_SSL: 'disable' }))).toThrow(/DATABASE_SSL/);
  });

  it('allows a loopback database without TLS, for a local production smoke test only', () => {
    const c = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: LOCAL_DB,
      COOKIE_SECURE: 'true',
      API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
      APP_ORIGINS: 'http://127.0.0.1:4000'
    });
    expect(c.databaseSsl).toBe(false);
  });

  it('refuses plain-HTTP origins that are not loopback', () => {
    expect(() => loadConfig(prod({ APP_ORIGINS: 'http://campus-bus.example.com' }))).toThrow(/https/);
  });

  it('refuses a demo password in production', () => {
    expect(() => loadConfig(prod({ DEMO_PASSWORD: 'long-enough-1' }))).toThrow(/DEMO_PASSWORD/);
  });

  it('refuses simulated GPS in production', () => {
    expect(() => loadConfig(prod({ ALLOW_SIMULATED_GPS: 'true' }))).toThrow(/ALLOW_SIMULATED_GPS/);
  });

  it('refuses insecure cookies in production', () => {
    expect(() => loadConfig(prod({ COOKIE_SECURE: 'false' }))).toThrow(/COOKIE_SECURE/);
  });

  it('reports every problem at once so an operator can fix them in one pass', () => {
    try {
      loadConfig(prod({ DATABASE_SSL: 'disable', APP_ORIGINS: 'http://x.example.com', DEMO_PASSWORD: 'long-enough-1' }));
      expect.unreachable();
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toMatch(/DATABASE_SSL/);
      expect(message).toMatch(/https/);
      expect(message).toMatch(/DEMO_PASSWORD/);
    }
  });
});

describe('public SEO origin', () => {
  const origin = 'https://transit.example';
  const env = {
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x',
    NODE_ENV: 'production',
    COOKIE_SECURE: 'true',
    API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
    APP_ORIGINS: origin,
    PUBLIC_SITE_ORIGIN: origin
  };

  it('uses the explicitly configured production origin', () => {
    expect(loadConfig(env).publicSiteOrigin).toBe(origin);
    expect(loadConfig({ ...env, NODE_ENV: 'development' }).publicSiteOrigin).toBeUndefined();
  });

  it('defaults to the official CampusBus origin when production allows it', () => {
    const officialOrigin = 'https://campus-bus-klef.onrender.com';
    const production = { ...env, PUBLIC_SITE_ORIGIN: undefined };
    expect(loadConfig({ ...production, APP_ORIGINS: officialOrigin }).publicSiteOrigin).toBe(officialOrigin);
    expect(loadConfig(production).publicSiteOrigin).toBeUndefined();
  });

  it('rejects a different origin or an origin with a URL path', () => {
    expect(() => loadConfig({ ...env, PUBLIC_SITE_ORIGIN: 'https://other.example' })).toThrow('listed in APP_ORIGINS');
    expect(() => loadConfig({ ...env, PUBLIC_SITE_ORIGIN: origin + '/page' })).toThrow('without a trailing slash');
  });
});
