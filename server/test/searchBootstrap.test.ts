import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { csrfGuard, type AuthUser } from '../src/middleware/auth.js';
import { HttpError } from '../src/lib/http.js';
import { BING_REDIRECT, searchBootstrapRouter } from '../src/routes/searchBootstrap.js';

const at = Date.parse('2026-12-15T00:00:00Z');
const origin = 'https://mycampusbus.vercel.app';
const property = origin + '/';
const fixture = {
  SEARCH_OAUTH_BOOTSTRAP_UNTIL: '2026-12-15T00:20:00Z',
  SEARCH_BING_CLIENT_ID: 'fixture-client',
  SEARCH_BING_CLIENT_SECRET: 'fixture-secret',
};
const path = '/search-authorization';
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

async function host(options: Parameters<typeof searchBootstrapRouter>[0] = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const testSession = req.get('x-test-session');
    if (testSession !== 'none') {
      req.user = {
        sessionTokenHash: testSession ?? 'session-a', id: 1, scope: testSession === 'college' ? 'college' : 'platform',
        platformGranted: testSession !== 'revoked', reauthenticatedAt: new Date(testSession === 'stale' ? at - 600_000 : at + (req.get('x-test-stepup') ? 1 : 0)),
      } as AuthUser;
      req.csrfToken = 'fixture-csrf';
    }
    next();
  });
  app.use(csrfGuard(new Set([origin])));
  app.use(searchBootstrapRouter({ now: () => at, env: fixture, ...options }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof HttpError) res.status(err.status).json({ code: err.code, message: err.message });
    else res.status(500).json({ code: 'UNEXPECTED' });
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  if (!server.listening) await new Promise<void>((done) => server.once('listening', done));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const call = (suffix = '', body?: unknown, custom: Record<string, string> = {}) => fetch(base + path + suffix, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'fixture-csrf', Origin: origin, ...custom },
  });
  const start = async () => {
    const response = await call('/bing/start', {});
    expect(response.status).toBe(200);
    return new URL((await response.json()).authorize);
  };
  return { call, start };
}

function provider(options: { scope?: string; sites?: Array<{ Url: string; IsVerified: boolean }>; report?: unknown[] } = {}) {
  return vi.fn<typeof fetch>(async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/oauth/token')) {
      const params = init?.body as URLSearchParams;
      expect(params.get('client_id')).toBe('fixture-client');
      expect(params.get('client_secret')).toBe('fixture-secret');
      if (params.get('grant_type') === 'authorization_code') {
        expect(params.get('redirect_uri')).toBe(BING_REDIRECT);
        expect(params.get('code')).toBe('fixture-code');
        return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer', scope: options.scope });
      }
      expect(params.get('grant_type')).toBe('refresh_token');
      expect(params.get('refresh_token')).toBe('fixture-refresh');
      return Response.json({ access_token: 'fixture-verified-access', token_type: 'Bearer' });
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-verified-access');
    if (parsed.pathname.endsWith('/GetUserSites')) return Response.json({ d: options.sites ?? [{ Url: property, IsVerified: true }] });
    expect(parsed.pathname.endsWith('/GetRankAndTrafficStats')).toBe(true);
    expect(parsed.searchParams.get('siteUrl')).toBe(property);
    return Response.json({ d: options.report ?? [] });
  });
}

describe('one-time search authorization', () => {
  it('keeps API off when absent, expired, or configured beyond the activation window', async () => {
    for (const flag of [undefined, '2026-12-14T23:59:59Z', '2026-12-15T01:00:01Z']) {
      const { call } = await host({ env: { ...fixture, SEARCH_OAUTH_BOOTSTRAP_UNTIL: flag } });
      expect((await call()).status).toBe(404);
    }
  });

  it('requires a current authorized platform session, recent MFA step-up, and CSRF', async () => {
    const { call } = await host();
    expect((await call('', undefined, { 'x-test-session': 'none' })).status).toBe(401);
    for (const x of ['college', 'revoked', 'stale']) {
      expect((await call('/bing/start', {}, { 'x-test-session': x })).status).toBe(403);
    }
    expect((await call('/bing/start', {}, { 'x-csrf-token': 'wrong' })).status).toBe(403);
  });

  it('uses canonical read consent and verifies exact property plus actual refresh/report response once', async () => {
    const fetcher = provider();
    const { call, start } = await host({ fetcher });
    const url = await start();
    expect(url.origin + url.pathname).toBe('https://www.bing.com/webmasters/oauth/authorize');
    expect(url.searchParams.get('scope')).toBe('webmaster.read');
    expect(url.searchParams.get('redirect_uri')).toBe(BING_REDIRECT);
    expect(url.searchParams.has('client_secret')).toBe(false);
    const body = { state: url.searchParams.get('state'), code: 'fixture-code' };
    expect((await call('/bing/complete', body, { 'x-test-session': 'another-session' })).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await call('/bing/complete', body)).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    const completed = await call('/bing/complete', body, { 'x-test-stepup': 'fresh' });
    expect(completed.status).toBe(200);
    expect(completed.headers.get('Cache-Control')).toContain('no-store');
    expect(await completed.json()).toEqual({ refreshToken: 'fixture-refresh', reportRows: 0 });
    expect((await call('/bing/complete', body)).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it.each(['webmaster.read', 'Webmaster.read'])('accepts exact read-only provider echoes: %s', async (scope) => {
    const { call, start } = await host({ fetcher: provider({ scope }) });
    const started = await start();
    const result = await call('/bing/complete', { code: 'fixture-code', state: started.searchParams.get('state') }, { 'x-test-stepup': 'fresh' });
    expect(result.status).toBe(200);
  });

  it('does not release tokens under a broader grant or identity with additional sites', async () => {
    for (const variant of [
      { scope: 'Webmaster.manage' },
      { scope: 'webmaster.read webmaster.manage' },
      { scope: 'WEBMASTER.READ' },
      { sites: [{ Url: property, IsVerified: true }, { Url: 'https://unrelated.example/', IsVerified: true }] },
    ]) {
      const { call, start } = await host({ fetcher: provider(variant) });
      const started = await start();
      const result = await call('/bing/complete', { code: 'fixture-code', state: started.searchParams.get('state') }, { 'x-test-stepup': 'fresh' });
      expect(result.status).toBe(403);
      expect(await result.text()).not.toContain('fixture-refresh');
    }
  });

  it.each([
    ['invalid_client', 'BING_SETUP_INVALID_CLIENT'],
    ['invalid_grant', 'BING_SETUP_INVALID_GRANT'],
    ['invalid_scope', 'BING_SETUP_INVALID_SCOPE'],
    ['private-provider-error', 'BING_SETUP_PROVIDER_ERROR'],
    ['timeout-fixture', 'BING_SETUP_TIMEOUT'],
    ['network-fixture', 'BING_SETUP_NETWORK'],
  ])('returns fixed token diagnostics without raw data: %s', async (fixtureError, expectedCode) => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      if (fixtureError === 'timeout-fixture') throw new DOMException('private response detail', 'TimeoutError');
      if (fixtureError === 'network-fixture') throw new TypeError('private response detail');
      return Response.json({ error: fixtureError, error_description: 'private response detail' }, { status: 400 });
    });
    const { call, start } = await host({ fetcher });
    const started = await start();
    const result = await call('/bing/complete', { code: 'fixture-code', state: started.searchParams.get('state') }, { 'x-test-stepup': 'fresh' });
    const body = await result.json();
    expect(body.code).toBe(expectedCode);
    expect(body.message).not.toContain('private');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('never replaces a set Bing token; returns a Google preflight summary only after step-up', async () => {
    const googlePreflight = vi.fn(async () => ({ status: 'verified', rowCount: 1 }));
    const { call } = await host({ env: { ...fixture, SEARCH_BING_REFRESH_TOKEN: 'configured' }, googlePreflight });
    expect((await call('/bing/start', {})).status).toBe(409);
    expect((await call('/google/check', {}, { 'x-test-session': 'stale' })).status).toBe(403);
    expect(googlePreflight).not.toHaveBeenCalled();
    const response = await call('/google/check', {});
    expect(await response.json()).toEqual({ status: 'verified', rowCount: 1 });
    expect(googlePreflight).toHaveBeenCalledOnce();
  });
});
