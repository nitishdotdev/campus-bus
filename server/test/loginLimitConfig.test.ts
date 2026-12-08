import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

/** The server's sign-in limits come from validated environment settings. These are the defaults it runs with. */

const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x' };

describe('sign-in limit settings', () => {
  it('defaults to 5 failures per account and 200 per address in a 15 minute window', () => {
    const c = loadConfig(base);
    expect(c.loginFailuresPerAccount).toBe(5);
    expect(c.loginFailuresPerAddress).toBe(200);
    expect(c.loginWindowMs).toBe(15 * 60_000);
  });

  it('reads overrides from the environment', () => {
    const c = loadConfig({ ...base, LOGIN_FAILURES_PER_ACCOUNT: '8', LOGIN_FAILURES_PER_ADDRESS: '350', LOGIN_WINDOW_MINUTES: '30' });
    expect(c.loginFailuresPerAccount).toBe(8);
    expect(c.loginFailuresPerAddress).toBe(350);
    expect(c.loginWindowMs).toBe(30 * 60_000);
  });

  it.each([
    ['LOGIN_FAILURES_PER_ACCOUNT', '0'],
    ['LOGIN_FAILURES_PER_ACCOUNT', '51'],
    ['LOGIN_FAILURES_PER_ADDRESS', '5'],
    ['LOGIN_FAILURES_PER_ADDRESS', '50000'],
    ['LOGIN_WINDOW_MINUTES', '0'],
    ['LOGIN_WINDOW_MINUTES', '241']
  ])('refuses %s=%s', (name, value) => {
    expect(() => loadConfig({ ...base, [name]: value })).toThrow(name);
  });
});
