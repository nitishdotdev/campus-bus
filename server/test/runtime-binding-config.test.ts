import { describe, expect, it } from 'vitest';
import { loadConfig, loadTenantConfig } from '../src/config.js';
import { openRuntimePools } from '../src/db.js';

const platform = 'postgres://platform:fixture@127.0.0.1:1/none';
const tenantA = 'postgres://tenant_a:fixture@127.0.0.1:1/none';
const tenantB = 'postgres://tenant_b:fixture@127.0.0.1:1/none';

const config = {
  env: 'production' as const,
  databaseUrl: platform,
  databaseSsl: false,
  databasePoolMax: 10
};

describe('operator tenant credential bindings fail closed before connecting', () => {
  it('accepts a valid multi-college map without interpreting credentials as request input', () => {
    const bindings = { 1: tenantA, 2: tenantB };
    expect(loadConfig({ DATABASE_URL: platform, TENANT_DATABASE_URLS: JSON.stringify(bindings) }).tenantDatabaseUrls)
      .toEqual(bindings);
  });

  it.each(['invalid', 'null', '[]', '{}', '{"0":"secret"}', '{"01":"secret"}',
    '{"9007199254740992":"postgres://tenant:fixture@127.0.0.1:1/none"}'])(
    'rejects malformed operator configuration without echoing supplied credentials: %s',
    (input) => expect(() => loadConfig({ DATABASE_URL: platform, TENANT_DATABASE_URLS: input }))
      .toThrow(/^Invalid configuration: TENANT_DATABASE_URLS:/)
  );

  it('rejects simultaneous single and multi bindings, duplicate logins and a host override', async () => {
    await expect(openRuntimePools({ ...config, tenantDatabaseUrl: tenantA, tenantDatabaseUrls: { 1: tenantA } }))
      .rejects.toThrow(/not both/);
    await expect(openRuntimePools({ ...config, tenantDatabaseUrls: { 1: tenantA, 2: tenantA } }))
      .rejects.toThrow(/distinct/);
    await expect(openRuntimePools({ ...config, tenantDatabaseUrls: { 1: platform } }))
      .rejects.toThrow(/distinct/);
    await expect(openRuntimePools({ ...config, tenantDatabaseUrls: { 1: tenantA + '?host=external.invalid' } }))
      .rejects.toThrow(/same database/);
  });

  it('rejects insufficient aggregate connection capacity and test registration options in production', async () => {
    await expect(openRuntimePools({ ...config, databasePoolMax: 2, tenantDatabaseUrls: { 1: tenantA, 2: tenantB } }))
      .rejects.toThrow(/budget/);
    await expect(openRuntimePools({ ...config, tenantPoolReserve: 1, tenantDatabaseUrl: tenantA }))
      .rejects.toThrow(/only to disposable test fixtures/);
  });
});


describe('isolated tenant worker configuration', () => {
  const env = {
    NODE_ENV:'production', DATABASE_URL:tenantA,
    COOKIE_SECURE:'true', API_PROXY_SECRET:'q'.repeat(40),
    APP_ORIGINS:'https://campus.example.test'
  };

  it('permits only the explicit tenant config entrypoint without a platform MFA key', () => {
    const tenant = loadTenantConfig(env);
    expect(tenant.env).toBe('production');
    expect(tenant.platformMfaKey).toBeUndefined();
    expect(tenant.databaseUrl).toBe(tenantA);
    expect(tenant.cookieSecure).toBe(true);
    expect(() => loadConfig(env)).toThrow(/PLATFORM_MFA_KEY/);
  });

  it.each(['MIGRATION_DATABASE_URL','TENANT_DATABASE_URL','TENANT_DATABASE_URLS',
    'DATABASE_DIRECT_URL','PLATFORM_MFA_KEY','PASSWORD_RECOVERY_KEY','ACCOUNT_MAIL_API_KEY',
    'ACCOUNT_MAIL_FROM','ACCOUNT_MAIL_ORIGIN','DEMO_PASSWORD'])(
    'refuses accidentally inherited control-plane setting %s',
    setting => expect(() => loadTenantConfig({ ...env, [setting]:'not-a-runtime-secret' }))
      .toThrow('Tenant worker received forbidden control-plane configuration')
  );

  it('retains production transport and simulation safety guards', () => {
    expect(() => loadTenantConfig({ ...env, COOKIE_SECURE:'false' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadTenantConfig({ ...env, API_PROXY_SECRET:undefined })).toThrow(/API_PROXY_SECRET/);
    expect(() => loadTenantConfig({ ...env, ALLOW_SIMULATED_GPS:'true' })).toThrow(/ALLOW_SIMULATED_GPS/);
    expect(() => loadTenantConfig({ ...env, DATABASE_URL:'postgres://tenant:fixture@remote.example.test/db' }))
      .toThrow(/DATABASE_SSL/);
  });
});
