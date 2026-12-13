import { describe, expect, it } from 'vitest';
import { recoveryBaseUrl } from '../src/cli/recovery-config.js';

describe('recovery drill configuration', () => {
  it('refuses to run without an explicit connection string', () => {
    expect(() => recoveryBaseUrl({})).toThrow(/RECOVERY_BASE_URL is not set/);
    expect(() => recoveryBaseUrl({ RECOVERY_BASE_URL: '   ' })).toThrow(/is not set/);
  });

  it('never falls back to a built-in password', () => {
    // The old default was postgres:postgres. The drill must not accept it when nothing is configured.
    expect(() => recoveryBaseUrl({})).not.toThrow(/postgres:postgres/);
  });

  it('rejects malformed values and other schemes', () => {
    expect(() => recoveryBaseUrl({ RECOVERY_BASE_URL: 'not a url' })).toThrow(/not a valid URL/);
    expect(() => recoveryBaseUrl({ RECOVERY_BASE_URL: 'mysql://u:p@h/db' })).toThrow(/postgres:\/\//);
  });

  it('accepts an explicit postgres URL unchanged', () => {
    const value = 'postgres://recovery:secret@127.0.0.1:5432/postgres';
    expect(recoveryBaseUrl({ RECOVERY_BASE_URL: value })).toBe(value);
  });

  it('rejects an external database or a URL with extra connection options', () => {
    expect(() => recoveryBaseUrl({ RECOVERY_BASE_URL: 'postgres://recovery@db.example/postgres' })).toThrow(/loopback IP/);
    expect(() => recoveryBaseUrl({ RECOVERY_BASE_URL: 'postgres://recovery@127.0.0.1/postgres?application_name=fixture' }))
      .toThrow(/no URL options/);
    const local = 'postgresql://recovery@[::1]:5432/postgres';
    expect(recoveryBaseUrl({ RECOVERY_BASE_URL: local })).toBe(local);
  });
});
