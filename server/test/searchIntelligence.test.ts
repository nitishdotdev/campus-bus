import { generateKeyPairSync, verify } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { compareSearchPeriods, createSearchIntelligence, searchRange } from '../src/services/searchIntelligence.js';

const fixed = Date.parse('2026-12-14T10:00:00Z');
const env = {
  SEARCH_GOOGLE_CLIENT_ID: 'fixture-id',
  SEARCH_GOOGLE_CLIENT_SECRET: 'fixture-secret',
  SEARCH_GOOGLE_REFRESH_TOKEN: 'fixture-refresh',
};
const property = 'https://mycampusbus.vercel.app/';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const row = (key: string, impressions = 100) => ({ keys: [key], clicks: 20, impressions, position: 2 });

test('normalizes the final-day range and rejects unknown fields', () => {
  expect(searchRange({}, fixed)).toEqual({ start: '2026-11-13', end: '2026-12-10' });
  expect(searchRange({ start: '2026-12-08', end: '2026-12-14' }, fixed).end).toBe('2026-12-10');
  expect(() => searchRange({ property: 'https://example.org' }, fixed)).toThrow();
  expect(() => searchRange({ start: '2026-12-11', end: '2026-12-14' }, fixed)).toThrow();
});

test('missing credentials never issue a request', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const data = await createSearchIntelligence({ env: {}, fetcher, now: () => fixed })({});
  expect(data.google.status).toBe('not_configured');
  expect(data.bing.status).toBe('not_configured');
  expect(fetcher).not.toHaveBeenCalled();
});

test('fixed property, header auth, query privacy, exact pages, verified homepage and shared cache', async () => {
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      expect(String(init?.body)).toContain('client_secret=fixture-secret');
      return json({ access_token: 'fixture-bearer', expires_in: 3600 });
    }
    expect(String(url)).not.toMatch(/fixture|access_token|refresh_token/);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-bearer');
    expect(init?.redirect).toBe('error');
    if (url.startsWith('https://searchconsole.googleapis.com/v1/urlInspection/')) {
      expect(JSON.parse(String(init?.body))).toEqual({ inspectionUrl: property, siteUrl: property });
      return json({ inspectionResult: { indexStatusResult: { verdict: 'PASS', referringUrls: ['private'] } } });
    }
    expect(url).toContain(encodeURIComponent(property));
    if (url.includes('/sitemaps/')) return json({ path: property + 'sitemap.xml', isPending: false, errors: '0', lastDownloaded: '2026-12-12T09:00:00Z' });
    const body = JSON.parse(String(init?.body));
    expect(body.dataState).toBe('final');
    switch (body.dimensions[0]) {
      case 'date': return json({ rows: [row('2026-12-10'), row('1980-01-01')] });
      case 'query': return json({ rows: [
        row('CampusBus'), row('college bus app', 2), row('foo@example.org'), row('sensitive arbitrary name')
      ] });
      case 'page': return json({ rows: [row(property + 'features'), row(property + 'demo'), row(property + '?email=private')] });
      default: return json({ rows: [row('unused')] });
    }
  });
  const read = createSearchIntelligence({ env, fetcher, now: () => fixed });
  const [a, b] = await Promise.all([read({}), read({})]);
  expect(a).toEqual(b);
  expect(a.google.totals?.ctr).toBe(0.2);
  expect(a.google.topQueries?.map((r) => r.label)).toEqual(['campusbus']);
  expect(a.google.topPages?.map((r) => r.label)).toEqual(['/features']);
  expect(a.google.daily?.map((r) => r.date)).toEqual(['2026-12-10']);
  expect(a.google.indexing).toBe('indexed');
  expect(a.google.sitemap).toMatchObject({ status: 'submitted', processing: 'success', lastRead: '2026-12-12T09:00:00.000Z' });
  expect(JSON.stringify(a)).not.toMatch(/fixture|private|example\.org|arbitrary/);
  await read({});
  expect(fetcher).toHaveBeenCalledTimes(7);
});

test('provider errors redact body; authorization failure removes cached data', async () => {
  let now = fixed, blocked = false;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    if (String(input) === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-bearer' });
    return blocked ? json({ error: 'never repeat provider diagnostics' }, 403) : json({ rows: [row('unused')] });
  });
  const read = createSearchIntelligence({ env, fetcher, now: () => now });
  await read({});
  blocked = true;
  now += 31 * 60_000;
  const next = await read({});
  expect(next.google).toEqual({ status: 'forbidden' });

  const calls = fetcher.mock.calls.length;
  expect((await read({ start: '2026-12-08', end: '2026-12-10' })).google)
    .toEqual({ status: 'forbidden' });
  expect(fetcher).toHaveBeenCalledTimes(calls);

  now += 31 * 60_000;
  blocked = false;
  const restored = await read({ start: '2026-12-08', end: '2026-12-10' });
  expect(restored.google.status).toBe('ready');
  expect(fetcher.mock.calls.length).toBeGreaterThan(calls);
});

test('Bing OAuth uses header-only credentials and labels provider-dated breakdowns and omits incomplete totals', async () => {
  const p = 'https://mycampusbus.vercel.app/';
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/webmasters/oauth/token') {
      expect(String(init?.body)).toContain('grant_type=refresh_token');
      return json({ access_token: 'bing-bearer' });
    }
    expect(url.searchParams.get('siteUrl')).toBe(p);
    expect(url.searchParams.get('apikey')).toBeNull();
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer bing-bearer');
    const date = '/Date(' + Date.parse('2026-12-10T08:00:00Z') + '-0800)/';
    if (url.pathname.endsWith('/GetFeeds')) return json({ d: [{ Url: p + 'sitemap.xml', Status: 'Success', Submitted: date }] });
    if (url.pathname.endsWith('/GetUrlInfo')) {
      expect(JSON.parse(url.searchParams.get('url')!)).toBe(p);
      return json({ d: { Url: p, HttpStatus: 200, LastCrawledDate: date } });
    }
    if (url.pathname.endsWith('/GetQueryStats')) return json({ d: [
      { Query: 'CampusBus', Date: date, Clicks: 3, Impressions: 12 },
      { Query: 'private@example.com', Date: date, Clicks: 4, Impressions: 40 },
    ] });
    if (url.pathname.endsWith('/GetPageStats')) return json({ d: [
      { Query: p + 'features', Date: date, Clicks: 3, Impressions: 12 },
      { Query: p + 'demo', Date: date, Clicks: 4, Impressions: 40 },
    ] });
    return json({ d: [{ Date: '/Date(' + Date.parse('2026-12-10T08:00:00Z') + '-0800)/', Clicks: 3, Impressions: 6 }] });
  });
  const read = createSearchIntelligence({ fetcher, now: () => fixed, env: {
    SEARCH_BING_CLIENT_ID: 'bing-id', SEARCH_BING_CLIENT_SECRET: 'bing-secret', SEARCH_BING_REFRESH_TOKEN: 'bing-refresh',
  } });
  const incomplete = await read({ start: '2026-12-09', end: '2026-12-10' });
  expect(incomplete.bing).toMatchObject({ status: 'partial', totals: null,
    topPages: [{ label: '/features' }], topQueries: [{ label: 'campusbus' }],
    providerBreakdown: { dateSemantics: 'provider_snapshot', queriesReportedDate: '2026-12-10', pagesReportedDate: '2026-12-10' },
    indexing: 'not_verified', inspection: { path: '/', httpStatus: 200 },
    daily: [{ date: '2026-12-10', clicks: 3, impressions: 6, ctr: 0.5 }], sitemap: { status: 'submitted' } });
  expect((await read({ start: '2026-12-10', end: '2026-12-10' })).bing.totals)
    .toEqual({ clicks: 3, impressions: 6, ctr: 0.5, position: null });
});


test('discards a concurrent stale success after another range detects revoked access', async () => {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const firstStarted = new Promise<void>((resolve) => { entered = resolve; });
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-bearer' });
    if (!url.endsWith('/searchAnalytics/query')) return json({});
    const body = JSON.parse(String(init?.body));
    if (body.startDate === '2026-12-09') return json({}, 403);
    if (body.dimensions.length === 0) { entered(); await held; }
    return json({ rows: [row('unused')] });
  });
  const read = createSearchIntelligence({ env, fetcher, now: () => fixed });
  const oldAccess = read({ start: '2026-12-08', end: '2026-12-10' });
  await firstStarted;
  const revoked = await read({ start: '2026-12-09', end: '2026-12-10' });
  expect(revoked.google).toEqual({ status: 'forbidden' });
  release();
  expect((await oldAccess).google).toEqual({ status: 'forbidden' });
  expect((await read({ start: '2026-12-08', end: '2026-12-10' })).google.totals).toBeUndefined();
});


test('Google service account signs a short scoped assertion for Google only', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const env = {
    SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL: 'campusbus-search@campusbus-fixture.iam.gserviceaccount.com',
    SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: key.replace(/\n/g, '\\n'),
    SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID: 'abcdef0123'.repeat(4),
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      const payload = new URLSearchParams(String(init?.body));
      expect(payload.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
      expect(payload.get('client_secret')).toBeNull();
      const assertion = payload.get('assertion')!;
      const [h, p, signature] = assertion.split('.');
      expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({
        alg: 'RS256', typ: 'JWT', kid: env.SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID,
      });
      expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toEqual({
        iss: env.SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL,
        scope: 'https://www.googleapis.com/auth/webmasters.readonly',
        aud: 'https://oauth2.googleapis.com/token', iat: fixed / 1000, exp: fixed / 1000 + 300,
      });
      expect(verify('RSA-SHA256', Buffer.from(h + '.' + p), pair.publicKey, Buffer.from(signature!, 'base64url'))).toBe(true);
      return json({ access_token: 'scoped-bearer', expires_in: 3600 });
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer scoped-bearer');
    return json({ rows: [] });
  });
  const read = createSearchIntelligence({ env, fetcher, now: () => fixed });
  const response = await read({});
  expect(response.google.status).toBe('ready');
  expect(JSON.stringify(response)).not.toMatch(/scoped-bearer|gserviceaccount|PRIVATE KEY/);
  const mixed = createSearchIntelligence({ env: { ...env, SEARCH_GOOGLE_CLIENT_ID: 'mixed' }, fetcher, now: () => fixed });
  const invalid = createSearchIntelligence({ env: { ...env, SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'bad-value' }, fetcher, now: () => fixed });
  const calls = fetcher.mock.calls.length;
  expect((await mixed({})).google.status).toBe('not_configured');
  expect((await invalid({})).google.status).toBe('not_configured');
  expect(fetcher).toHaveBeenCalledTimes(calls);
});


test('compares only contiguous equal complete windows and distinguishes reported zeros', () => {
  const end = Date.parse('2026-12-10T00:00:00Z'), span = 86_400_000;
  const date = (i: number) => new Date(end - i * span).toISOString().slice(0, 10);
  const days = Array.from({ length: 60 }, (_, i) => ({
    date: date(i), clicks: i < 7 ? 3 : 0, impressions: i < 7 ? 10 : 0, ctr: i < 7 ? 0.3 : null, position: null,
  }));
  const result = compareSearchPeriods(days, { start: date(59), end: date(0) });
  expect(result.weekly).toMatchObject({
    status: 'available', current: { start: date(6), end: date(0), clicks: 21, impressions: 70, ctr: 0.3 },
    previous: { start: date(13), end: date(7), clicks: 0, impressions: 0, ctr: null },
    changes: { clicks: 21, impressions: 70, ctrPoints: null },
  });
  expect(result.monthly).toMatchObject({
    status: 'available', current: { start: date(29), end: date(0) }, previous: { start: date(59), end: date(30) },
  });
  expect(compareSearchPeriods(days.filter((r) => r.date !== date(8)), { start: date(59), end: date(0) }))
    .toEqual({ weekly: { status: 'incomplete_data' }, monthly: { status: 'incomplete_data' } });
  expect(compareSearchPeriods(days, { start: date(12), end: date(0) }))
    .toEqual({ weekly: { status: 'insufficient_range' }, monthly: { status: 'insufficient_range' } });
});

test('honors bounded retry-after from an auxiliary probe, retaining only stamped stale aggregate', async () => {
  let time = fixed, throttled = false;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') return json({ access_token: 'fixture-bearer', expires_in: 3600 });
    if (url.includes('/sitemaps/') && throttled) {
      return new Response('never returned', { status: 429, headers: { 'Retry-After': '5400' } });
    }
    return json({ rows: [row('unused')] });
  });
  const read = createSearchIntelligence({ env, fetcher, now: () => time });
  const good = await read({});
  time += 31 * 60_000;
  throttled = true;
  const blocked = await read({});
  expect(blocked.google).toMatchObject({ status: 'rate_limited', stale: true, fetchedAt: good.google.fetchedAt,
    retryAt: new Date(time + 90 * 60_000).toISOString() });
  expect(JSON.stringify(blocked)).not.toContain('never returned');
  const calls = fetcher.mock.calls.length;
  time += 60 * 60_000;
  expect((await read({})).google.retryAt).toBe(blocked.google.retryAt);
  expect(fetcher).toHaveBeenCalledTimes(calls);
});

