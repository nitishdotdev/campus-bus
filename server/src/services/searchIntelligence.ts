import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { fail, parseBody } from '../lib/http.js';

const PROPERTY = 'https://mycampusbus.vercel.app/';
const SITEMAP = PROPERTY + 'sitemap.xml';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_READ_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const GOOGLE_ASSERTION_SECONDS = 300;
const BING_TOKEN = 'https://www.bing.com/webmasters/oauth/token';
const GOOGLE = 'https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(PROPERTY);
const BING = 'https://www.bing.com/webmaster/api.svc/json/';
const DAY = 86_400_000;
const FRESH_MS = 30 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
const MAX_PROVIDER_RETRY_MS = 24 * 60 * 60_000;
const MAX_BYTES = 768 * 1024;
const MAX_RANGES = 12;
const MAX_REFRESHES = 8;
const SAFE_PATHS = new Set(['/', '/how-it-works', '/about', '/faq', '/code-of-conduct', '/privacy',
  '/terms', '/contact', '/features', '/live-bus-tracking', '/for-students', '/for-drivers', '/for-colleges']);
const SAFE_QUERIES = new Set(['campusbus', 'campus bus', 'campus bus tracking', 'college bus tracking',
  'college bus tracker', 'campus bus tracker', 'campus bus app', 'college bus app', 'campus transport management',
  'college transport management', 'track campus bus', 'campus shuttle tracker', 'campus bus eta']);
const querySchema = z.strictObject({ start: z.iso.date().optional(), end: z.iso.date().optional() });
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const ts = (date: string) => Date.parse(date + 'T00:00:00Z');

export function searchRange(query: unknown, now: number) {
  const { start, end } = parseBody(querySchema, query);
  // Request final Search Console rows only. The effective end is conservative
  // for provider lag and provider reporting time zones, not an IST product day.
  const latest = day(now - 4 * DAY);
  const effective = end && end < latest ? end : latest;
  if (start === undefined && end === undefined) {
    return { start: day(ts(effective) - 27 * DAY), end: effective };
  }
  if (!start || !end || start < '2020-01-01' || end > day(now + 330 * 60_000) ||
      start > effective || ts(end) - ts(start) >= 90 * DAY) {
    throw fail(400, 'INVALID_SEARCH_RANGE', 'Choose 1–90 days that include completed search reporting dates.');
  }
  return { start, end: effective };
}

type Range = ReturnType<typeof searchRange>;
type Metrics = { clicks: number; impressions: number; ctr: number | null; position: number | null };
type Row = Metrics & { label: string };
type Traffic = Pick<Metrics, 'clicks' | 'impressions' | 'ctr'>;
type Period = Range & Traffic;
type Comparison = {
  status: 'available';
  current: Period;
  previous: Period;
  changes: { clicks: number; impressions: number; ctrPoints: number | null };
} | { status: 'insufficient_range' | 'incomplete_data' };

export function compareSearchPeriods(days: Array<Metrics & { date: string }> | null | undefined, range: Range) {
  const byDate = new Map((days ?? []).map((d) => [d.date, d]));
  const compare = (length: number): Comparison => {
    const end = ts(range.end);
    if (ts(range.start) > end - (2 * length - 1) * DAY) return { status: 'insufficient_range' };
    const period = (until: number): Period | null => {
      let clicks = 0, impressions = 0;
      const start = until - (length - 1) * DAY;
      for (let cursor = start; cursor <= until; cursor += DAY) {
        const row = byDate.get(day(cursor));
        if (!row) return null;
        clicks += row.clicks;
        impressions += row.impressions;
      }
      const observed = metrics(clicks, impressions, null);
      return observed ? { start: day(start), end: day(until), clicks, impressions, ctr: observed.ctr } : null;
    };
    const current = period(end), previous = period(end - length * DAY);
    if (!current || !previous) return { status: 'incomplete_data' };
    return {
      status: 'available', current, previous,
      changes: {
        clicks: current.clicks - previous.clicks, impressions: current.impressions - previous.impressions,
        ctrPoints: current.ctr !== null && previous.ctr !== null ? (current.ctr - previous.ctr) * 100 : null,
      },
    };
  };
  return { weekly: compare(7), monthly: compare(30) };
}
type Status = 'not_configured' | 'forbidden' | 'rate_limited' | 'unavailable' | 'ready' | 'partial';
type OAuthCredential = { mode: 'oauth'; clientId: string; clientSecret: string; refreshToken: string };
type GoogleServiceAccount = { mode: 'service_account'; email: string; key: KeyObject; keyId: string | undefined };
type Credential = OAuthCredential | GoogleServiceAccount;
type Provider = 'google' | 'bing';
type Snapshot = {
  status: Status;
  fetchedAt?: string;
  stale?: boolean;
  retryAt?: string;
  comparisons?: ReturnType<typeof compareSearchPeriods>;
  totals?: Metrics | null;
  daily?: Array<Metrics & { date: string }> | null;
  topQueries?: Row[] | null;
  topPages?: Row[] | null;
  sitemap?: { status: 'submitted' | 'not_found' | 'unavailable'; lastSubmitted?: string; lastRead?: string; processing?: 'pending' | 'success' | 'error' | 'unknown' };
  inspection?: { path: '/'; canonical?: 'matches' | 'differs'; crawl?: 'allowed' | 'blocked'; lastCrawled?: string; httpStatus?: number };
  providerBreakdown?: { dateSemantics: 'provider_snapshot'; queriesReportedDate?: string; pagesReportedDate?: string };
  indexing?: 'not_verified' | 'indexed' | 'not_indexed';
  coverage?: { firstDay: string; lastDay: string; observedDays: number };
};
type State = { snapshot: Snapshot; at: number; retryAt: number };
const credential = (env: NodeJS.ProcessEnv, prefix: string): OAuthCredential | null => {
  const read = (suffix: string) => env[prefix + '_' + suffix]?.trim() ?? '';
  const clientId = read('CLIENT_ID'), clientSecret = read('CLIENT_SECRET'), refreshToken = read('REFRESH_TOKEN');
  return [clientId, clientSecret, refreshToken].every((value) => value.length >= 1 && value.length <= 4096)
    ? { mode: 'oauth', clientId, clientSecret, refreshToken } : null;
};
function googleCredential(env: NodeJS.ProcessEnv): Credential | null {
  const email = env.SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? '';
  const textKey = env.SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim() ?? '';
  const keyId = env.SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID?.trim() || undefined;
  if (!email && !textKey && !keyId) return credential(env, 'SEARCH_GOOGLE');
  if (['SEARCH_GOOGLE_CLIENT_ID', 'SEARCH_GOOGLE_CLIENT_SECRET', 'SEARCH_GOOGLE_REFRESH_TOKEN']
    .some((name) => !!env[name]?.trim())) return null;
  if (email.length > 254 || !/^[a-z0-9][a-z0-9-]*@[a-z0-9][a-z0-9-]*\.iam\.gserviceaccount\.com$/.test(email) ||
      textKey.length > 8192 || (keyId && !/^[a-f0-9]{40}$/.test(keyId))) return null;
  // Google service account key material is unencrypted PKCS#8 RSA. Validate
  // at startup; never include parser input or errors in logs or responses.
  const pem = textKey.replace(/\\n/g, '\n').trim();
  if (!/^-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PRIVATE KEY-----$/.test(pem)) return null;
  try {
    const key = createPrivateKey({ key: pem, format: 'pem', type: 'pkcs8' });
    const bits = key.asymmetricKeyDetails?.modulusLength;
    return key.asymmetricKeyType === 'rsa' && bits && bits >= 2048 && bits <= 4096
      ? { mode: 'service_account', email, key, keyId } : null;
  } catch { return null; }
}

function googleAssertion(c: GoogleServiceAccount, now: number) {
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const header = encode({ alg: 'RS256', typ: 'JWT', ...(c.keyId ? { kid: c.keyId } : {}) });
  const payload = encode({ iss: c.email, scope: GOOGLE_READ_SCOPE, aud: GOOGLE_TOKEN,
    iat, exp: iat + GOOGLE_ASSERTION_SECONDS });
  const claims = header + '.' + payload;
  return claims + '.' + sign('RSA-SHA256', Buffer.from(claims), c.key).toString('base64url');
}
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown) => Array.isArray(value) ? value.slice(0, 300) as unknown[] : [];
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const metrics = (c: unknown, i: unknown, p: unknown): Metrics | null => {
  const clicks = count(c), impressions = count(i);
  return clicks === null || impressions === null ? null : {
    clicks, impressions, ctr: impressions > 0 ? clicks / impressions : null, position: number(p)
  };
};
const dateIn = (value: unknown, range: Range): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && value >= range.start && value <= range.end;
const safeLabel = (value: unknown, dimension: 'date' | 'query' | 'page', range: Range): string | null => {
  if (dimension === 'date') return dateIn(value, range) ? value : null;
  if (typeof value !== 'string' || value.length > 160) return null;
  if (dimension === 'query') {
    // Exact allowlist, not regex-only PII guessing. Excludes names, emails,
    // phone numbers, arbitrary provider search text and sparse long tails.
    const query = value.toLowerCase().trim().replace(/\s+/g, ' ');
    return SAFE_QUERIES.has(query) ? query : null;
  }
  if (!value.startsWith(PROPERTY)) return null;
  const path = '/' + value.slice(PROPERTY.length);
  return SAFE_PATHS.has(path) ? path : null;
};
const safeStamp = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.+-]+(?:Z)?$/.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : undefined;
class ProviderError extends Error {
  constructor(readonly status: 'forbidden' | 'rate_limited' | 'unavailable' | 'not_found',
    readonly retryAfter: string | null = null) { super(status); }
}

function throttledProbe(results: Array<PromiseSettledResult<Record<string, unknown>>>, now: number) {
  let longest: ProviderError | undefined, delay = -1;
  for (const result of results) {
    if (result.status === 'rejected' && result.reason instanceof ProviderError && result.reason.status === 'rate_limited') {
      const retry = providerRetryDelay(result.reason.retryAfter, now);
      if (retry > delay) { longest = result.reason; delay = retry; }
    }
  }
  if (longest) throw longest;
}

function providerRetryDelay(value: string | null, now: number) {
  if (!value || value.length > 64) return FRESH_MS;
  const duration = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(duration)) return FRESH_MS;
  return Math.min(MAX_PROVIDER_RETRY_MS, Math.max(FRESH_MS, duration));
}

async function request(fetcher: typeof fetch, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(3500) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderError(response.status === 429 ? 'rate_limited' : response.status === 404 ? 'not_found' :
      [400, 401, 403].includes(response.status) ? 'forbidden' : 'unavailable',
      response.status === 429 ? response.headers.get('retry-after') : null);
  }
  if (!response.body || Number(response.headers.get('content-length') || 0) > MAX_BYTES) {
    await response.body?.cancel();
    throw new ProviderError('unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, body = '';
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_BYTES) throw new ProviderError('unavailable');
      body += decoder.decode(item.value, { stream: true });
    }
    return record(JSON.parse(body + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function googleRows(data: Record<string, unknown>, dimension: 'date' | 'query' | 'page', range: Range): Row[] {
  const result: Row[] = [], seen = new Set<string>();
  for (const raw of array(data.rows)) {
    const row = record(raw);
    const label = safeLabel(array(row.keys)[0], dimension, range);
    const m = metrics(row.clicks, row.impressions, row.position);
    if (!label || !m || seen.has(label) || (dimension === 'query' && m.impressions < 10)) continue;
    seen.add(label);
    result.push({ label, ...m });
  }
  return dimension === 'date' ? result.sort((a, b) => a.label.localeCompare(b.label)) : result.slice(0, 10);
}

function bingDate(value: unknown): { localDay: string; timestamp: string } | null {
  if (typeof value !== 'string') return null;
  const m = /^\/Date\((\d{10,14})([+-])(\d{2})(\d{2})\)\/$/.exec(value);
  if (!m) return null;
  const offset = (Number(m[3]) * 60 + Number(m[4])) * (m[2] === '+' ? 1 : -1);
  const date = Number(m[1]) + offset * 60_000;
  return Math.abs(offset) <= 840 && Number.isFinite(date) && Number(m[4]) < 60
    ? { localDay: day(date), timestamp: new Date(Number(m[1])).toISOString() } : null;
}

function bingBreakdown(data: Record<string, unknown>, dimension: 'query' | 'page', currentDay: string) {
  if (!Array.isArray(data.d)) return { rows: null };
  const items = array(data.d).map(record);
  const reportedDate = items.map((row) => bingDate(row.Date)?.localDay)
    .filter((date): date is string => !!date && date >= '2020-01-01' && date <= currentDay).sort().at(-1);
  if (!reportedDate) return { rows: null };
  const result: Row[] = [], seen = new Set<string>();
  for (const row of items) {
    if (bingDate(row.Date)?.localDay !== reportedDate) continue;
    const label = safeLabel(row.Query, dimension, { start: reportedDate, end: reportedDate });
    const m = metrics(row.Clicks, row.Impressions, row.AvgImpressionPosition);
    if (!label || !m || seen.has(label) || (dimension === 'query' && m.impressions < 10)) continue;
    seen.add(label);
    result.push({label, ...m});
  }
  return { rows: result.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 10), reportedDate };
}

export function createSearchIntelligence({
  env = process.env, fetcher = fetch, now = Date.now,
}: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => number } = {}) {
  // Read only explicit secrets at startup; do not put them in serializable config,
  // browser bundles, URLs, error bodies, persistence, or provider request logs.
  const credentials = {
    google: googleCredential(env), bing: credential(env, 'SEARCH_BING'),
  };
  const cache = new Map<string, State>();
  const pending = new Map<string, Promise<Snapshot>>();
  const quota = { google: { until: 0, count: 0, backoff: 0, forbiddenUntil: 0, authorizationEpoch: 0 }, bing: { until: 0, count: 0, backoff: 0, forbiddenUntil: 0, authorizationEpoch: 0 } };
  const tokens = new Map<Provider, { value: string; until: number }>();
  const tokenPending = new Map<Provider, Promise<string>>();

  async function token(provider: Provider, c: Credential) {
    const old = tokens.get(provider);
    if (old && old.until > now()) return old.value;
    const already = tokenPending.get(provider);
    if (already) return already;
    const url = provider === 'google' ? GOOGLE_TOKEN : BING_TOKEN;
    if (c.mode === 'service_account' && provider !== 'google') throw new ProviderError('unavailable');
    const params: Record<string, string> = c.mode === 'service_account'
      ? { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: googleAssertion(c, now()) }
      : { grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken };
    const body = new URLSearchParams(params);
    const next = request(fetcher, url, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body
    }).then((data) => {
      const value = data.access_token;
      if (typeof value !== 'string' || !/^[A-Za-z0-9._~+/=-]{1,4096}$/.test(value)) throw new ProviderError('unavailable');
      const seconds = Math.min(number(data.expires_in) ?? 300, 3600);
      tokens.set(provider, { value, until: now() + Math.max(0, seconds - 60) * 1000 });
      return value;
    }).finally(() => tokenPending.delete(provider));
    tokenPending.set(provider, next);
    return next;
  }

  async function google(range: Range, headers: Record<string, string>): Promise<Snapshot> {
    const part = (dimensions: string[], rowLimit: number) => request(fetcher, GOOGLE + '/searchAnalytics/query', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate: range.start, endDate: range.end, type: 'web',
        dataState: 'final', dimensions, rowLimit }),
    });
    const [all, trend, queries, pages, sitemap, inspected] = await Promise.allSettled([
      part([], 1), part(['date'], 90), part(['query'], 40), part(['page'], 40),
      request(fetcher, GOOGLE + '/sitemaps/' + encodeURIComponent(SITEMAP), { headers }),
      request(fetcher, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionUrl: PROPERTY, siteUrl: PROPERTY }),
      }),
    ]);
    if (all.status === 'rejected') throw all.reason;
    throttledProbe([trend, queries, pages, sitemap, inspected], now());
    const row = record(array(all.value.rows)[0]);
    const site = sitemap.status === 'fulfilled' ? sitemap.value : null;
    const index = inspected.status === 'fulfilled'
      ? record(record(inspected.value.inspectionResult).indexStatusResult) : null;
    const verdict = index?.verdict;
    const siteMatched = site?.path === SITEMAP;
    const errors = typeof site?.errors === 'string' && /^\d{1,15}$/.test(site.errors)
      ? count(Number(site.errors)) : count(site?.errors);
    const fetched = safeStamp(site?.lastDownloaded);
    return {
      status: [trend, queries, pages, sitemap, inspected].every((x) => x.status === 'fulfilled') ? 'ready' : 'partial',
      totals: metrics(row.clicks, row.impressions, row.position),
      daily: trend.status === 'fulfilled'
        ? googleRows(trend.value, 'date', range).map(({ label, ...m }) => ({ date: label, ...m })) : null,
      topQueries: queries.status === 'fulfilled' ? googleRows(queries.value, 'query', range) : null,
      topPages: pages.status === 'fulfilled' ? googleRows(pages.value, 'page', range) : null,
      sitemap: { status: site?.path === SITEMAP ? 'submitted' :
        sitemap.status === 'rejected' && sitemap.reason instanceof ProviderError && sitemap.reason.status === 'not_found'
          ? 'not_found' : 'unavailable',
        lastSubmitted: siteMatched ? safeStamp(site?.lastSubmitted) : undefined,
        lastRead: siteMatched ? fetched : undefined,
        processing: siteMatched ? site?.isPending === true ? 'pending' : errors && errors > 0 ? 'error' :
          errors === 0 && fetched ? 'success' : 'unknown' : undefined },
      inspection: index ? { path: '/',
        canonical: typeof index.googleCanonical === 'string' ? index.googleCanonical === PROPERTY ? 'matches' : 'differs' : undefined,
        crawl: index.robotsTxtState === 'ALLOWED' ? 'allowed' : index.robotsTxtState === 'DISALLOWED' ? 'blocked' : undefined,
        lastCrawled: safeStamp(index.lastCrawlTime),
      } : undefined,
      // Fixed homepage URL only; this is not a site-wide indexed-page count.
      indexing: verdict === 'PASS' ? 'indexed' : verdict === 'FAIL' || verdict === 'NEUTRAL' ? 'not_indexed' : 'not_verified',
    };
  }

  async function bing(range: Range, headers: Record<string, string>): Promise<Snapshot> {
    const get = (name: 'GetRankAndTrafficStats' | 'GetFeeds' | 'GetUrlInfo' | 'GetQueryStats' | 'GetPageStats') =>
      request(fetcher, BING + name + '?' + new URLSearchParams(
        name === 'GetUrlInfo' ? { siteUrl: PROPERTY, url: JSON.stringify(PROPERTY) } : { siteUrl: PROPERTY }
      ), { headers });
    const [traffic, sitemap, urlInfo, queries, pages] = await Promise.allSettled([
      get('GetRankAndTrafficStats'), get('GetFeeds'), get('GetUrlInfo'), get('GetQueryStats'), get('GetPageStats'),
    ]);
    if (traffic.status === 'rejected') throw traffic.reason;
    throttledProbe([sitemap, urlInfo, queries, pages], now());
    if (!Array.isArray(traffic.value.d)) throw new ProviderError('unavailable');
    const dates = new Map<string, Metrics>();
    for (const raw of array(traffic.value.d)) {
      const row = record(raw), date = bingDate(row.Date)?.localDay, m = metrics(row.Clicks, row.Impressions, null);
      if (dateIn(date, range) && m && !dates.has(date)) dates.set(date, m);
    }
    const daily = [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, m]) => ({ date, ...m }));
    const coverage = daily.length ? { firstDay: daily[0]!.date, lastDay: daily.at(-1)!.date, observedDays: daily.length } : undefined;
    const complete = coverage?.observedDays === (ts(range.end) - ts(range.start)) / DAY + 1;
    const feeds = sitemap.status === 'fulfilled' && Array.isArray(sitemap.value.d) ? array(sitemap.value.d) : null;
    const feed = feeds?.map(record).find((x) => x.Url === SITEMAP);
    const info = urlInfo.status === 'fulfilled' ? record(urlInfo.value.d) : {};
    const probe = info.Url === PROPERTY;
    const status = count(info.HttpStatus);
    const currentDay = day(now());
    const q = queries.status === 'fulfilled' ? bingBreakdown(queries.value, 'query', currentDay) : { rows: null };
    const p = pages.status === 'fulfilled' ? bingBreakdown(pages.value, 'page', currentDay) : { rows: null };
    return {
      status: complete && feeds && probe && q.rows && p.rows ? 'ready' : 'partial',
      totals: complete ? metrics(daily.reduce((c, m) => c + m.clicks, 0), daily.reduce((c, m) => c + m.impressions, 0), null) : null,
      daily, coverage, topPages: p.rows, topQueries: q.rows,
      providerBreakdown: { dateSemantics: 'provider_snapshot', queriesReportedDate: q.reportedDate, pagesReportedDate: p.reportedDate },
      sitemap: { status: feed ? 'submitted' : feeds ? 'not_found' : 'unavailable',
        lastSubmitted: bingDate(feed?.Submitted)?.timestamp, lastRead: bingDate(feed?.LastCrawled)?.timestamp,
        processing: feed?.Status === 'Success' ? 'success' : feed ? 'unknown' : undefined },
      inspection: probe ? { path: '/', lastCrawled: bingDate(info.LastCrawledDate)?.timestamp,
        httpStatus: status !== null && status >= 100 && status <= 599 ? status : undefined } : undefined,
      // Documented GetUrlInfo has crawl/HTTP fields, not an authoritative indexed verdict.
      indexing: 'not_verified',
    };
  }


  async function read(provider: Provider, range: Range): Promise<Snapshot> {
    const c = credentials[provider];
    if (!c) return { status: 'not_configured' };
    const key = [provider, range.start, range.end].join('/');
    const time = now(), cached = cache.get(key), q = quota[provider];
    // Authorization denial is provider-wide, not a per-range 429 quota response.
    if (q.forbiddenUntil > time) return { status: 'forbidden' };
    if (cached && cached.retryAt > time) return cached.snapshot;
    const previous = pending.get(key);
    if (previous) return previous;
    const stale = (status: Status): Snapshot => cached?.snapshot.fetchedAt && time - cached.at <= STALE_MS &&
      (status === 'unavailable' || status === 'rate_limited')
      ? { ...cached.snapshot, status, stale: true } : { status };
    if (q.until <= time) { q.until = time + 60 * 60_000; q.count = 0; }
    if (q.backoff > time || q.count >= MAX_REFRESHES || pending.size >= 2) {
      const retry = q.backoff > time ? q.backoff : q.count >= MAX_REFRESHES ? q.until : null;
      return { ...stale('rate_limited'), retryAt: retry ? new Date(retry).toISOString() : undefined };
    }
    q.count++;
    const authorizationEpoch = q.authorizationEpoch;
    const work = (async () => {
      try {
        const headers = { Accept: 'application/json', Authorization: 'Bearer ' + await token(provider, c) };
        const data = await (provider === 'google' ? google(range, headers) : bing(range, headers));
        if (authorizationEpoch !== q.authorizationEpoch) return { status: 'forbidden' } as const;
        const observed = now();
        const snapshot = { ...data, fetchedAt: new Date(observed).toISOString(), stale: false,
          comparisons: compareSearchPeriods(data.daily, range) };
        cache.set(key, { snapshot, at: observed, retryAt: observed + FRESH_MS });
        return snapshot;
      } catch (error) {
        if (authorizationEpoch !== q.authorizationEpoch) return { status: 'forbidden' } as const;
        const status = error instanceof ProviderError && error.status !== 'not_found' ? error.status : 'unavailable';
        if (status === 'forbidden') {
          // Reject older responses that were still in flight when access failed.
          q.authorizationEpoch++;
          tokens.delete(provider);
          for (const entry of cache.keys()) if (entry.startsWith(provider + '/')) cache.delete(entry);
          q.forbiddenUntil = now() + FRESH_MS;
        }
        if (status === 'rate_limited') q.backoff = time + providerRetryDelay(
          error instanceof ProviderError ? error.retryAfter : null, time,
        );
        const snapshot = { ...stale(status),
          retryAt: status === 'rate_limited' ? new Date(q.backoff).toISOString() : undefined };

        cache.set(key, { snapshot, at: snapshot.stale ? cached!.at : time, retryAt: time + 60_000 });
        return snapshot;
      } finally {
        pending.delete(key);
        while (cache.size > MAX_RANGES) cache.delete(cache.keys().next().value!);
      }
    })();
    pending.set(key, work);
    return work;
  }

  return async (query: unknown) => {
    const range = searchRange(query, now());
    const [gsc, bwt] = await Promise.all([read('google', range), read('bing', range)]);
    return { property: PROPERTY, range, google: gsc, bing: bwt };
  };
}



