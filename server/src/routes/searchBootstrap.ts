import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { fail, parseBody } from '../lib/http.js';
import { requirePlatform, requireRecentAuth } from '../middleware/auth.js';

const ORIGIN = 'https://mycampusbus.vercel.app';
const PROPERTY = ORIGIN + '/';
export const BING_REDIRECT = ORIGIN + '/super-admin/search-authorization';
const BING_AUTHORIZE = 'https://www.bing.com/webmasters/oauth/authorize';
const BING_TOKEN = 'https://www.bing.com/webmasters/oauth/token';
const BING_API = 'https://www.bing.com/webmaster/api.svc/json/';
const READ_SCOPE = 'webmaster.read';
const STATE_MS = 4 * 60_000;
const MAX_WINDOW_MS = 60 * 60_000;
const MAX_PENDING = 16;
const MAX_PROVIDER_BYTES = 256 * 1024;
const stateKey = (state: string) => createHash('sha256').update(state).digest('hex');
const bodySchema = z.strictObject({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().regex(/^[A-Za-z0-9._~+/=-]{1,2048}$/),
});
const token = z.string().regex(/^[A-Za-z0-9._~+/=-]{1,4096}$/);
const grantSchema = z.object({
  access_token: token, refresh_token: token, token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(256).optional(),
});
const verificationSchema = z.object({
  d: z.tuple([z.object({ Url: z.literal(PROPERTY), IsVerified: z.literal(true) })]),
});
const refreshSchema = z.object({
  access_token: token, refresh_token: token.optional(), token_type: z.string().regex(/^bearer$/i),
  scope: z.string().max(256).optional(),
});
const reportSchema = z.object({ d: z.array(z.unknown()).max(500) });

function tokenFailure(body: unknown) {
  const label = typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;
  switch (label) {
    case 'invalid_client': return fail(403, 'BING_SETUP_INVALID_CLIENT', 'Bing rejected the OAuth client (invalid_client).');
    case 'invalid_grant': return fail(403, 'BING_SETUP_INVALID_GRANT', 'Bing rejected the OAuth grant (invalid_grant).');
    case 'invalid_scope': return fail(403, 'BING_SETUP_INVALID_SCOPE', 'Bing rejected the requested scope (invalid_scope).');
    default: return fail(502, 'BING_SETUP_PROVIDER_ERROR', 'Bing returned an authorization error (provider_error).');
  }
}

function requestFailure(err: unknown) {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    ? fail(504, 'BING_SETUP_TIMEOUT', 'The Bing request timed out (timeout).')
    : fail(502, 'BING_SETUP_NETWORK', 'The Bing connection failed (network_error).');
}

async function requestJson(fetcher: typeof fetch, url: URL | string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(6000) });
  } catch (err) {
    throw requestFailure(err);
  }
  const tokenEndpoint = url === BING_TOKEN;
  if ((!response.ok && (!tokenEndpoint || response.status === 429)) || !response.body ||
      Number(response.headers.get('content-length')) > MAX_PROVIDER_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 429) throw fail(429, 'BING_SETUP_THROTTLED', 'Bing temporarily throttled the verification. Try again later.');
    if ([400, 401, 403].includes(response.status)) {
      throw fail(403, 'BING_SETUP_REJECTED', 'Bing rejected the client credentials, authorization, or property grant.');
    }
    throw fail(502, 'BING_SETUP_UNAVAILABLE', 'Bing did not return an available authorization or report response.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, content = '';
  try {
    while (true) {
      const result = await reader.read().catch((err: unknown) => { throw requestFailure(err); });
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > MAX_PROVIDER_BYTES) throw tokenFailure(null);
      content += decoder.decode(result.value, { stream: true });
    }
    let body: unknown;
    try {
      body = JSON.parse(content + decoder.decode());
    } catch {
      throw tokenFailure(null);
    }
    if (tokenEndpoint && (!response.ok || (typeof body === 'object' && body !== null && 'error' in body))) {
      throw tokenFailure(body);
    }
    return body;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function assertReadScope(scope: string | undefined) {
  // Microsoft's documented successful token response does not include a scope
  // field; OAuth 2.0 permits omission only if scope equals the requested scope.
  // Permit only the exact read scope, in request form or documented display casing.
  if (scope !== undefined && scope.trim() !== READ_SCOPE && scope.trim() !== 'Webmaster.read') {
    throw fail(403, 'BING_SETUP_SCOPE', 'Bing did not return the exact read-only grant.');
  }
}

export function searchBootstrapRouter({
  env = process.env, fetcher = fetch, now = Date.now, googlePreflight,
}: {
  env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => number;
  googlePreflight?: () => Promise<unknown>;
} = {}) {
  const router = Router();
  const deadlineText = env.SEARCH_OAUTH_BOOTSTRAP_UNTIL?.trim() ?? '';
  const deadline = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(deadlineText)
    ? Date.parse(deadlineText) : NaN;
  // A disabled deployment or accidental distant timestamp cannot become
  // enabled later without an explicit bounded activation and restart.
  const bootEnabled = deadline > now() && deadline - now() <= MAX_WINDOW_MS;
  const pending = new Map<string, { user: number; session: string; expires: number; initialStepUp: number }>();
  const inFlight = new Set<string>();
  const active = () => bootEnabled && now() < deadline;
  const bingClient = () => {
    const clientId = env.SEARCH_BING_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.SEARCH_BING_CLIENT_SECRET?.trim() ?? '';
    return token.safeParse(clientId).success && token.safeParse(clientSecret).success
      ? { clientId, clientSecret } : null;
  };
  router.use('/search-authorization', (_req, res, next) => {
    res.set({'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', 'X-Robots-Tag': 'noindex'});
    if (!active()) return next(fail(404, 'NOT_FOUND', 'Not found.'));
    next();
  }, requirePlatform());

  router.get('/search-authorization', (_req, res) => {
    res.json({ bingReady: bingClient() !== null && !env.SEARCH_BING_REFRESH_TOKEN?.trim(), googleReady: !!googlePreflight });
  });

  router.post('/search-authorization/bing/start', requireRecentAuth(undefined, now), (req, res) => {
    if (req.get('origin') !== ORIGIN) throw fail(403, 'BING_SETUP_ORIGIN', 'Use the canonical CampusBus site to authorize Bing.');
    const client = bingClient();
    if (!client || env.SEARCH_BING_REFRESH_TOKEN?.trim()) {
      throw fail(409, 'BING_SETUP_CONFIG', 'The Bing client is missing, or a refresh token already exists.');
    }
    const user = req.user!;
    for (const [key, entry] of pending) {
      if (entry.expires <= now() || entry.session === user.sessionTokenHash) pending.delete(key);
    }
    if (pending.size >= MAX_PENDING) throw fail(429, 'BING_SETUP_BUSY', 'Too many pending Bing authorizations.');
    const state = randomBytes(32).toString('base64url');
    pending.set(stateKey(state), { user: user.id, session: user.sessionTokenHash, initialStepUp: user.reauthenticatedAt!.getTime(), expires: Math.min(deadline, now() + STATE_MS) });
    const authorize = new URL(BING_AUTHORIZE);
    authorize.search = new URLSearchParams({
      client_id: client.clientId, redirect_uri: BING_REDIRECT, response_type: 'code', scope: READ_SCOPE, state,
    }).toString();
    res.json({ authorize: authorize.toString() });
  });

  router.post('/search-authorization/bing/complete', requireRecentAuth(undefined, now), async (req, res) => {
    if (req.get('origin') !== ORIGIN) throw fail(403, 'BING_SETUP_ORIGIN', 'Use the canonical CampusBus site to authorize Bing.');
    const { code, state } = parseBody(bodySchema, req.body);
    const key = stateKey(state);
    const entry = pending.get(key), user = req.user!;
    if (!entry || entry.expires <= now() || entry.session !== user.sessionTokenHash || entry.user !== user.id) {
      throw fail(403, 'BING_SETUP_STATE', 'This Bing authorization is no longer valid for this session. Start again.');
    }
    if ((user.reauthenticatedAt?.getTime() ?? 0) <= entry.initialStepUp) {
      throw fail(403, 'BING_SETUP_CONFIRM', 'Confirm your Super Admin identity again after returning from Bing.');
    }
    if (inFlight.has(entry.session)) throw fail(409, 'BING_SETUP_BUSY', 'A Bing authorization is already being checked.');
    pending.delete(key);
    inFlight.add(entry.session);
    try {
      const client = bingClient();
      if (!client || env.SEARCH_BING_REFRESH_TOKEN?.trim()) {
        throw fail(409, 'BING_SETUP_CONFIG', 'Bing setup needs the existing OAuth client and no existing refresh token.');
      }
      const exchange = async (params: Record<string, string>) => requestJson(fetcher, BING_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...params }),
      });
      const grant = grantSchema.safeParse(await exchange({ grant_type: 'authorization_code',
        redirect_uri: BING_REDIRECT, code }));
      if (!grant.success) throw fail(502, 'BING_SETUP_NO_TOKEN', 'Bing did not return a usable authorization and refresh token.');
      assertReadScope(grant.data.scope);
      const refreshed = refreshSchema.safeParse(await exchange({ grant_type: 'refresh_token', refresh_token: grant.data.refresh_token }));
      if (!refreshed.success) throw fail(502, 'BING_SETUP_REFRESH_FAILED', 'Bing did not accept the refresh grant.');
      assertReadScope(refreshed.data.scope);
      const headers = { Accept: 'application/json', Authorization: 'Bearer ' + refreshed.data.access_token };
      const sites = verificationSchema.safeParse(await requestJson(fetcher, BING_API + 'GetUserSites', { headers }));
      if (!sites.success) {
        throw fail(403, 'BING_SETUP_PROPERTY', 'Use a Bing identity that has access only to the exact CampusBus property.');
      }
      const report = new URL(BING_API + 'GetRankAndTrafficStats');
      report.searchParams.set('siteUrl', PROPERTY);
      const result = reportSchema.safeParse(await requestJson(fetcher, report, { headers }));
      if (!result.success || !active()) {
        throw fail(502, 'BING_SETUP_NO_REPORT', 'Bing did not return a usable report during the setup window.');
      }
      // One-time transfer to the owner's clipboard via the MFA browser only.
      // No token is persisted server-side, logged, or returned in a URL.
      res.json({ refreshToken: refreshed.data.refresh_token ?? grant.data.refresh_token, reportRows: result.data.d.length });
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string' && err.code.startsWith('BING_SETUP_')) throw err;
      throw fail(502, 'BING_SETUP_UNAVAILABLE', 'Bing authorization or report verification could not be completed.');
    } finally {
      inFlight.delete(entry.session);
    }
  });

  router.post('/search-authorization/google/check', requireRecentAuth(undefined, now), async (req, res) => {
    if (req.get('origin') !== ORIGIN || !googlePreflight) {
      throw fail(404, 'NOT_FOUND', 'Not found.');
    }
    const key = req.user!.sessionTokenHash;
    if (inFlight.has(key) || inFlight.size >= MAX_PENDING) {
      throw fail(429, 'SEARCH_SETUP_BUSY', 'A search authorization check is already running.');
    }
    inFlight.add(key);
    try {
      const result = await googlePreflight();
      if (!active()) throw fail(404, 'NOT_FOUND', 'Not found.');
      res.json(result);
    } catch {
      throw fail(502, 'GOOGLE_SETUP_UNAVAILABLE', 'Google verification could not be completed.');
    } finally {
      inFlight.delete(key);
    }
  });
  return router;
}
