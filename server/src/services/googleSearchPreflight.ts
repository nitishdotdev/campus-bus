const PROPERTY = 'https://mycampusbus.vercel.app/';
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TOKEN = 'https://oauth2.googleapis.com/token';
const SITES = 'https://www.googleapis.com/webmasters/v3/sites';
const READ = SITES + '/' + encodeURIComponent(PROPERTY) + '/searchAnalytics/query';
const LIMIT = 8;

type RefreshFailure = 'refresh_client_rejected' | 'refresh_grant_rejected' | 'refresh_scope_rejected' | 'refresh_timeout' |
  'refresh_network_error' | 'refresh_malformed_response' | 'refresh_http_rejected';
type Failure = 'credentials_missing' | RefreshFailure | 'scope_unverified' |
  'property_check_failed' | 'property_unavailable' | 'property_not_isolated' | 'report_read_failed';
type Result = { status: Failure } | { status: 'verified'; hasRows: boolean; rowCount: number };
type Options = { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => number };

function record(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}

async function request(fetcher: typeof fetch, url: string, init: RequestInit) {
  try {
    const r = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (r.ok) return record(await r.json());
  } catch {
    // Never propagate provider bodies, URLs, credentials or fetch errors.
  }
  return undefined;
}

async function refreshAccess(fetcher: typeof fetch, body: URLSearchParams): Promise<
  { token: Record<string, unknown> } | { status: RefreshFailure }
> {
  const signal = AbortSignal.timeout(5000);
  let response: Response;
  try {
    response = await fetcher(TOKEN, { method: 'POST', body, redirect: 'error', signal });
  } catch (error) {
    return { status: signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
      ? 'refresh_timeout' : 'refresh_network_error' };
  }
  if (!response.ok && response.status !== 400 && response.status !== 401) {
    return { status: 'refresh_http_rejected' };
  }
  let payload: Record<string, unknown> | undefined;
  try {
    payload = record(await response.json());
  } catch {
    return { status: signal.aborted ? 'refresh_timeout'
      : response.ok ? 'refresh_malformed_response' : 'refresh_http_rejected' };
  }
  if (!response.ok) {
    // Map only exact documented identifiers. Never forward descriptions, raw
    // responses, URLs, credentials, or provider-specific fields.
    if (payload?.error === 'invalid_client' || payload?.error === 'unauthorized_client') {
      return { status: 'refresh_client_rejected' };
    }
    if (payload?.error === 'invalid_grant') return { status: 'refresh_grant_rejected' };
    if (payload?.error === 'invalid_scope') return { status: 'refresh_scope_rejected' };
    return { status: 'refresh_http_rejected' };
  }
  return payload ? { token: payload } : { status: 'refresh_malformed_response' };
}

export async function preflightGoogleSearch({
  env = process.env, fetcher = fetch, now = Date.now,
}: Options = {}): Promise<Result> {
  const id = env.SEARCH_GOOGLE_CLIENT_ID?.trim();
  const secret = env.SEARCH_GOOGLE_CLIENT_SECRET?.trim();
  const refresh = env.SEARCH_GOOGLE_REFRESH_TOKEN?.trim();
  if (!id || !secret || !refresh) return { status: 'credentials_missing' };
  const refreshed = await refreshAccess(fetcher, new URLSearchParams({
    client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token',
  }));
  if ('status' in refreshed) return refreshed;
  const { token } = refreshed;
  const access = token.access_token;
  if (typeof access !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(access) ||
      typeof token.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer') {
    return { status: 'refresh_malformed_response' };
  }
  // Scope can be omitted on a refresh response. That is not affirmative proof.
  // Do not send a token as a query parameter to a tokeninfo endpoint.
  if (typeof token.scope !== 'string' || token.scope.trim() !== SCOPE) return { status: 'scope_unverified' };
  const headers = { Authorization: 'Bearer ' + access };
  const sites = await request(fetcher, SITES, { method: 'GET', headers });
  if (!sites || (sites.siteEntry !== undefined && !Array.isArray(sites.siteEntry))) {
    return { status: 'property_check_failed' };
  }
  const entries = Array.isArray(sites.siteEntry) ? sites.siteEntry.map(record) : [];
  if (entries.some((entry) => !entry || typeof entry.siteUrl !== 'string' || typeof entry.permissionLevel !== 'string')) {
    return { status: 'property_check_failed' };
  }
  const allowed = entries.filter((entry) => entry?.permissionLevel !== 'siteUnverifiedUser');
  if (!allowed.some((entry) => entry?.siteUrl === PROPERTY &&
    ['siteRestrictedUser', 'siteFullUser', 'siteOwner'].includes(String(entry.permissionLevel)))) {
    return { status: 'property_unavailable' };
  }
  if (allowed.length !== 1) return { status: 'property_not_isolated' };

  const day = (ago: number, instant: number) => new Date(instant - ago * 86_400_000).toISOString().slice(0, 10);
  const instant = now();
  if (!Number.isFinite(instant) || Math.abs(instant) > 8e15) return { status: 'report_read_failed' };
  const report = await request(fetcher, READ, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      startDate: day(10, instant), endDate: day(3, instant), dimensions: ['date'],
      type: 'web', dataState: 'final', rowLimit: LIMIT,
    }),
  });
  // Google may omit rows for a valid empty report. Still require an actual
  // Search Analytics response, not an arbitrary successful JSON body.
  if (!report || !['auto', 'byProperty', 'byPage'].includes(String(report.responseAggregationType)) ||
      (report.rows !== undefined && !Array.isArray(report.rows))) return { status: 'report_read_failed' };
  const rows = Array.isArray(report.rows) ? report.rows : [];
  if (rows.length > LIMIT || rows.some((raw) => {
    const row = record(raw);
    return !row || !Array.isArray(row.keys) || row.keys.length !== 1 ||
      typeof row.keys[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.keys[0]) ||
      typeof row.impressions !== 'number' || !Number.isFinite(row.impressions) || row.impressions < 0;
  })) return { status: 'report_read_failed' };
  return { status: 'verified', hasRows: rows.length > 0, rowCount: rows.length };
}
