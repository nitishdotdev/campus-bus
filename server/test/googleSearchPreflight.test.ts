import { expect, test, vi } from 'vitest';
import { preflightGoogleSearch } from '../src/services/googleSearchPreflight.js';

const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
const property = 'https://mycampusbus.vercel.app/';
const sites = 'https://www.googleapis.com/webmasters/v3/sites';
const env = {
  SEARCH_GOOGLE_CLIENT_ID: 'fixture-id',
  SEARCH_GOOGLE_CLIENT_SECRET: 'fixture-secret',
  SEARCH_GOOGLE_REFRESH_TOKEN: 'fixture-refresh',
};
const token = { token_type: 'Bearer', access_token: 'fixture-access', scope };
const siteEntry = [{ siteUrl: property, permissionLevel: 'siteRestrictedUser' }];
const okReport = { responseAggregationType: 'byProperty' };
const now = () => Date.parse('2026-12-15T12:00:00Z');
function mock(...responses: unknown[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => {
    if (!responses.length) throw new Error('unexpected outbound request');
    return Response.json(responses.shift());
  });
}

test('does not make requests without all three credentials', async () => {
  const fetcher = mock();
  expect(await preflightGoogleSearch({ env: {}, fetcher })).toEqual({ status: 'credentials_missing' });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([undefined, 'wrong', scope + ' https://www.googleapis.com/auth/webmasters'])(
  'unverified or excess scope blocks all API calls',
  async (scope) => {
    const fetcher = mock({ ...token, scope });
    expect(await preflightGoogleSearch({ env, fetcher })).toEqual({ status: 'scope_unverified' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test('reports only sanitized counts after exactly three confined requests', async () => {
  const fetcher = mock(token, { siteEntry }, {
    ...okReport, rows: [{ keys: ['2026-12-06'], impressions: 8, clicks: 1 }],
  });
  expect(await preflightGoogleSearch({ env, fetcher, now })).toEqual({
    status: 'verified', hasRows: true, rowCount: 1,
  });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    'https://oauth2.googleapis.com/token', sites, sites + '/' + encodeURIComponent(property) + '/searchAnalytics/query',
  ]);
  for (const [, init] of fetcher.mock.calls) expect(init?.redirect).toBe('error');
  expect(fetcher.mock.calls[0]?.[1]?.body).toBeInstanceOf(URLSearchParams);
  expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body))).toEqual({
    startDate: '2026-12-05', endDate: '2026-12-12', dimensions: ['date'],
    type: 'web', dataState: 'final', rowLimit: 8,
  });
});

test('refuses a near match and an identity with unrelated property access', async () => {
  const near = mock(token, { siteEntry: [{ ...siteEntry[0], siteUrl: property.slice(0, -1) }] });
  expect(await preflightGoogleSearch({ env, fetcher: near })).toEqual({ status: 'property_unavailable' });
  expect(near).toHaveBeenCalledTimes(2);
  const broad = mock(token, { siteEntry: [...siteEntry, { ...siteEntry[0], siteUrl: 'https://example.com/' }] });
  expect(await preflightGoogleSearch({ env, fetcher: broad })).toEqual({ status: 'property_not_isolated' });
  expect(broad).toHaveBeenCalledTimes(2);
});

test('distinguishes a valid empty report from arbitrary 200 JSON', async () => {
  expect(await preflightGoogleSearch({ env, now, fetcher: mock(token, { siteEntry }, okReport) }))
    .toEqual({ status: 'verified', hasRows: false, rowCount: 0 });
  expect(await preflightGoogleSearch({ env, now, fetcher: mock(token, { siteEntry }, {}) }))
    .toEqual({ status: 'report_read_failed' });
});

test('does not propagate thrown provider errors or sensitive body data', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('fixture-secret'));
  expect(await preflightGoogleSearch({ env, fetcher })).toEqual({ status: 'refresh_network_error' });
});

test.each([
  ['invalid_client', 401, 'refresh_client_rejected'],
  ['unauthorized_client', 400, 'refresh_client_rejected'],
  ['invalid_grant', 400, 'refresh_grant_rejected'],
  ['invalid_scope', 400, 'refresh_scope_rejected'],
  ['wrong-client secret-shaped input', 400, 'refresh_http_rejected'],
  ['invalid_grant', 503, 'refresh_http_rejected'],
] as const)('classifies only allowlisted error codes: %s (%i)', async (error, status, expected) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    error, error_description: 'fixture-secret', refresh_token: 'fixture-refresh',
  }, { status }));
  expect(await preflightGoogleSearch({ env, fetcher })).toEqual({ status: expected });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('distinguishes timeout from network failure without copying error text', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('fixture-refresh', 'TimeoutError'));
  expect(await preflightGoogleSearch({ env, fetcher })).toEqual({ status: 'refresh_timeout' });
});

test('rejects malformed success payloads without requesting sites', async () => {
  for (const response of [new Response('fixture-secret'), Response.json([]), Response.json({ ...token, token_type: 'Basic' })]) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    expect(await preflightGoogleSearch({ env, fetcher })).toEqual({ status: 'refresh_malformed_response' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});
