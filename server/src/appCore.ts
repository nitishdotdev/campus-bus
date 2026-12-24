import { randomUUID } from 'node:crypto';
import { auditRequest } from './lib/audit.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { migrationsDir } from './cli/migrate.js';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { Config } from './config.js';
import { isLoginBoundCollegeDb, type Db } from './db.js';
import type { LiveHub } from './realtime/hub.js';
import { rateLimitAddress, validProxyKey } from './lib/rateLimitAddress.js';
import { HttpError, fail } from './lib/http.js';
import { logger } from './lib/logger.js';
import { csrfGuard, loadSession, loadSessionVia, passwordChangeGate } from './middleware/auth.js';
import type { SessionRecord } from './lib/sessions.js';
import type { ActivityFeature } from './services/meaningfulActivity.js';
import { isTenantBrokerRoute } from './runtimeRoutePolicy.js';
export { isTenantBrokerRoute } from './runtimeRoutePolicy.js';
import type { createSearchIntelligence } from './services/searchIntelligence.js';

export interface RateLimits {
  /** Window for sign-in and sign-up limits (ms). */
  windowMs: number;
  /** Failed sign-in attempts allowed per account per window. */
  loginFailuresPerAccount: number;
  /** Failed sign-in attempts allowed per network address per window. Successful sign-ins never count. */
  loginPerIp: number;
  /** Sign-up requests allowed per network address per window. */
  signupPerIp: number;
  /** Telemetry samples allowed per driver per minute. */
  telemetryPerMinute: number;
  /** All API requests (any route, any method) allowed per network address per minute. */
  apiPerMinuteIp: number;
  /**
   * All API requests allowed per account per minute, summed over every session the account holds.
   * Stops one account from multiplying its per-session budget by signing in more browsers.
   */
  apiPerMinuteAccount: number;
  /** Sign-in attempts (successful or not) allowed per account per window. Caps session issuance. */
  sessionIssuePerAccount: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  windowMs: 15 * 60_000,
  loginFailuresPerAccount: 5,
  loginPerIp: 200,
  signupPerIp: 20,
  telemetryPerMinute: 120,
  apiPerMinuteIp: 600,
  // Three browsers' worth of a per-session budget. A household or a team of staff sharing one admin
  // account can work normally; a single account cannot exceed this with any number of sessions.
  apiPerMinuteAccount: 1800,
  // Each sign-in creates a session. 120 attempts per account per 15 minutes is far beyond a person
  // signing in on several devices, and bounds how fast session rows can be created for one account.
  sessionIssuePerAccount: 120
};

export interface AppOptions {
  config: Config;
  db: Db;
  hub: LiveHub;
  releaseRevision?: string;
  limits?: Partial<RateLimits>;
  /** Built client directory, served when SERVE_CLIENT=true. */
  clientDir?: string;
  readSearch?: ReturnType<typeof createSearchIntelligence>;
  /** Isolated production platform only: supervisor-provisioned immutable worker IDs, never request data. */
  runtimeCollegeBindings?: ReadonlySet<number>;
}

/** A tenant worker has a single immutable DB login and no platform SQL capability. */
export interface TenantPlane {
  collegeId: number;
  resolveSession(token: string): Promise<SessionRecord | null>;
  readiness(): Promise<void>;
  observeActivity(req: Request, feature: ActivityFeature): Promise<void> | undefined;
  /** Fixed account, recovery, feedback and consent HTTP capabilities, not DB query IPC. */
  broker: express.RequestHandler;
}

const CONSTRAINT_ERRORS: Record<string, [string, string]> = {
  users_email_key: ['EMAIL_TAKEN', 'An account with this email already exists.'],
  buses_code_key: ['CODE_TAKEN', 'A bus with this code already exists.'],
  routes_code_key: ['CODE_TAKEN', 'A route with this code already exists.'],
  assignments_one_active_driver: ['DRIVER_ALREADY_ASSIGNED', 'This driver already has an active assignment.'],
  assignments_one_active_bus: ['BUS_ALREADY_ASSIGNED', 'This bus already has an active assignment.'],
  trips_one_active_per_driver: ['TRIP_ALREADY_ACTIVE', 'A trip is already active.'],
  trips_one_active_per_bus: ['TRIP_ALREADY_ACTIVE', 'A trip is already active on this bus.']
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://tile.openstreetmap.org https://maps.geoapify.com",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ');

export interface AppRouteMounts {
  tenantBefore?: (app: express.Express, context: AppMountContext) => void;
  platform?: (app: express.Express, context: AppMountContext) => void;
  tenantAfter?: (app: express.Express, context: AppMountContext) => void;
}
export interface AppMountContext { opts: AppOptions; limits: RateLimits; tenant?: TenantPlane }
export function createAppWithMounts(opts: AppOptions, mounts: AppRouteMounts): express.Express {
  if (opts.runtimeCollegeBindings || !mounts.platform || !mounts.tenantBefore || !mounts.tenantAfter) throw new Error('Missing application route mounts');
  return buildApp(opts, mounts);
}

/** Isolated tenant integration entrypoint: the caller must supply an attested tenant pool and fixed broker. */
export function createIsolatedTenantAppWithMounts(opts: AppOptions & { tenant: TenantPlane }, mounts: AppRouteMounts): express.Express {
  if (opts.runtimeCollegeBindings || !isLoginBoundCollegeDb(opts.db, opts.tenant.collegeId) || opts.config.platformMfaKey ||
      opts.config.passwordRecoveryKey || opts.config.accountMail || opts.config.databaseDirectUrl ||
      opts.config.tenantDatabaseUrls || opts.config.tenantDatabaseUrl) {
    throw new Error('Tenant request plane requires one immutable college login and no platform credentials');
  }
  if (mounts.platform || !mounts.tenantBefore || !mounts.tenantAfter) throw new Error('Invalid tenant route mounts');
  return buildApp(opts, mounts, opts.tenant);
}

/** Platform process serves only auth/consent/feedback and platform routes; it never mounts tenant data handlers. */
export function createIsolatedPlatformAppWithMounts(opts: AppOptions & { runtimeCollegeBindings: ReadonlySet<number> }, mounts: AppRouteMounts): express.Express {
  if (opts.config.tenantDatabaseUrls || opts.config.tenantDatabaseUrl) {
    throw new Error('Platform request plane must not be given tenant credentials');
  }
  if (!mounts.platform || mounts.tenantBefore || mounts.tenantAfter) throw new Error('Invalid platform route mounts');
  if (!opts.runtimeCollegeBindings.size || [...opts.runtimeCollegeBindings].some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Isolated platform requires verified college worker bindings');
  }
  return buildApp({ ...opts, runtimeCollegeBindings: new Set(opts.runtimeCollegeBindings) }, mounts, undefined, true);
}

function buildApp(opts: AppOptions, mounts: AppRouteMounts, tenant?: TenantPlane, platformOnly = false): express.Express {
  const { config, db } = opts;
  const limits: RateLimits = { ...DEFAULT_RATE_LIMITS, ...opts.limits };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // The live socket connects to this host directly, so the backend must also pin HTTPS.
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    // Geolocation is needed by the driver's device on this origin only.
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestPath = req.path.toLowerCase();
    const isApi = requestPath === '/api' || requestPath.startsWith('/api/');
    res.setHeader('Cache-Control', isApi ? 'no-store' : 'no-cache');
    if (!isApi) return next();
    const started = Date.now();
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      logger.info({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started, requestId }, 'request');
    });
    auditRequest.run(requestId, next);
  });

  const allowedOrigins = new Set(config.appOrigins);
  // Coarse per-address ceiling for the whole API. Health and readiness are exempt so
  // platform probes cannot be rate limited into a false outage.
  // Students on one campus share one public address, so a per-address budget alone lets one busy
  // student lock out the rest. Signed-in requests therefore draw on a per-session budget, and anonymous
  // requests on a per-address one. A higher per-address backstop, sized for a whole campus, runs
  // before the session lookup so a flood of forged cookies cannot reach the database unchecked.
  const limitMessage = { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute and try again.' } };
  const skipProbes = (req: Request) => req.path === '/health' || req.path === '/ready';
  // Each rejection is logged with the budget that refused it, so an operator can tell a per-user
  // ceiling from a per-address one. Logged at warn level, which is visible in production logs.
  const rejectLogged = (budget: 'address-backstop' | 'request-budget' | 'account-budget') => (req: Request, res: Response) => {
    const scope = budget === 'address-backstop' ? 'address' : budget === 'account-budget' ? 'account' : req.user ? 'session' : 'address';
    const limitPerMinute =
      budget === 'address-backstop' ? limits.apiPerMinuteIp * 5 : budget === 'account-budget' ? limits.apiPerMinuteAccount : limits.apiPerMinuteIp;
    logger.warn({ budget, scope, method: req.method, path: req.path, userId: req.user?.id, limitPerMinute }, 'api rate limit reached');
    // The budget name is returned so a client or an operator can tell which ceiling was reached.
    res.status(429).json({
      error: { ...limitMessage.error, details: { budget, scope } }
    });
  };
  const addressBackstop = rateLimit({
    windowMs: 60_000,
    limit: limits.apiPerMinuteIp * 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    skip: skipProbes,
    handler: rejectLogged('address-backstop')
  });
  const accountBudget = rateLimit({
    windowMs: 60_000,
    limit: limits.apiPerMinuteAccount,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `account:${req.user!.id}`,
    // Only signed-in requests count against an account. Anonymous traffic is covered per address.
    skip: (req) => skipProbes(req) || !req.user,
    handler: rejectLogged('account-budget')
  });
  const requestBudget = rateLimit({
    windowMs: 60_000,
    limit: limits.apiPerMinuteIp,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // Keyed by the browser's session, not the account: each signed-in browser or tab-set is a separate client.
    // Keying by account let one administrator's concurrent sessions share a single 600 requests per minute,
    // so a page load fanning out to roughly 20 calls could starve every other session on that account.
    keyGenerator: (req) => (req.user ? `session:${req.user.sessionTokenHash}` : rateLimitAddress(req, config.apiProxySecret)),
    skip: skipProbes,
    handler: rejectLogged('request-budget')
  });
  app.use('/api', (req, _res, next) => {
    const key = req.get('x-campusbus-proxy-key');
    const keyValid = key !== undefined && validProxyKey(key, config.apiProxySecret);
    // In production every API request must come through the Vercel proxy, which adds the key.
    // Health and readiness stay open for the platform's own probes (Render checks /api/ready).
    const probe = req.path === '/health' || req.path === '/ready';
    if (config.env === 'production' && !probe && !keyValid) {
      logger.warn({ path: req.path, keyPresent: key !== undefined }, 'direct API request refused');
      return next(fail(503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.'));
    }
    if (key !== undefined && !keyValid) {
      return next(fail(503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.'));
    }
    next();
  });
  app.use('/api', addressBackstop);
  app.use('/api', tenant ? loadSessionVia(tenant.resolveSession, { scope: 'college', collegeId: tenant.collegeId }) : loadSession(db));
  app.use('/api', requestBudget);
  app.use('/api', accountBudget);
  app.use('/api', csrfGuard(allowedOrigins));
  app.use('/api', passwordChangeGate());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Ready only when the database answers and every migration file on disk has been applied.
  // A new release that ships a migration is not ready until the migration step has run.
  const expectedMigrations = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).length;
  app.get('/api/ready', async (_req, res, next) => {
    try {
      if (tenant) {
        await tenant.readiness();
        if (opts.releaseRevision) res.setHeader('X-CampusBus-Revision', opts.releaseRevision);
        res.json({ status: 'ready' });
        return;
      }
      await db.query('SELECT 1');
      const table = await db.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok");
      if (!table.rows[0]?.ok) {
        res.status(503).json({ status: 'not_ready', reason: 'migrations_not_applied' });
        return;
      }
      const applied = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
      if ((applied.rows[0]?.n ?? 0) < expectedMigrations) {
        res.status(503).json({ status: 'not_ready', reason: 'migrations_pending' });
        return;
      }
      if (opts.releaseRevision) {
        res.setHeader('X-CampusBus-Revision', opts.releaseRevision);
      }
      res.json({ status: 'ready' });
    } catch (err) {
      next(err);
    }
  });

  if (tenant) {
    // The broker sees only fixed endpoint capabilities. The tenant data handlers below
    // can neither mount platform routes nor receive a platform pool.
    app.use('/api', (req, res, next) => {
      if (isTenantBrokerRoute(req.method, req.path)) return tenant.broker(req, res, next);
      if (req.path.startsWith('/auth/') || req.path === '/auth' || req.path.startsWith('/super-admin/') || req.path === '/super-admin') {
        return next(fail(404, 'NOT_FOUND', 'Not found.'));
      }
      next();
    });
  }

  if (platformOnly) {
    app.use('/api', (req, _res, next) => {
      if (req.path === '/config' || isTenantBrokerRoute(req.method, req.path) ||
          req.path === '/super-admin' || req.path.startsWith('/super-admin/')) return next();
      return next(fail(404, 'NOT_FOUND', 'Not found.'));
    });
    app.get('/api/config', (_req, res) => res.json({ thresholds: config.thresholds,
      geofenceRadiusM: config.geofence.radiusM, telemetryIntervalMs: 5000,
      simulatedGpsAllowed: config.simulatedGpsAllowed, timeZone: 'Asia/Kolkata' }));
  } else {
    mounts.tenantBefore!(app, { opts, limits, tenant });
  }
  if (!tenant) mounts.platform!(app, { opts, limits });
  if (!platformOnly) mounts.tenantAfter!(app, { opts, limits, tenant });

  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
    next(new HttpError(404, 'NOT_FOUND', 'Not found.'));
  });

  if (config.serveClient && opts.clientDir && existsSync(opts.clientDir)) {
    const dir = opts.clientDir;
    const indexFile = path.join(dir, 'index.html');
    const siteOrigin = config.publicSiteOrigin;
    const privateShell = path.join(dir, 'app.html');
    const generatedSitemap = path.join(dir, 'sitemap.xml');
    const publicHtml = new Map([['/', indexFile]]);
    for (const page of ['how-it-works', 'about', 'privacy', 'terms', 'contact', 'faq', 'code-of-conduct', 'features', 'live-bus-tracking', 'for-students', 'for-drivers', 'for-colleges']) {
      const file = path.join(dir, `${page}.html`);
      if (existsSync(file)) publicHtml.set(`/${page}`, file);
    }

    app.get('/sitemap.xml', (_req, res) => {
      if (!siteOrigin) return res.sendStatus(404);
      const urls = Array.from(publicHtml.keys(), (route) => `<url><loc>${siteOrigin}${route}</loc></url>`).join('');
      res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>
`
      );
    });

    const buildOrigin = existsSync(generatedSitemap)
      ? readFileSync(generatedSitemap, 'utf8').match(/<loc>(https:\/\/[^/]+)\//)?.[1]
      : undefined;
    for (const [route, file] of publicHtml) {
      let html = readFileSync(file, 'utf8');
      if (siteOrigin && buildOrigin) {
        html = html.replaceAll(buildOrigin, siteOrigin);
      } else if (siteOrigin && route === '/') {
        html = html.replace('content="/brand/social-preview.png"', `content="${siteOrigin}/brand/social-preview.png"`)
          .replace('</head>', `<link rel="canonical" href="${siteOrigin}/" />
<meta property="og:url" content="${siteOrigin}/" />
</head>`);
      } else if (buildOrigin) {
        html = html.replace(/<link data-campusbus-meta rel="canonical"[^>]*>/, '')
          .replace(/<meta data-campusbus-meta property="og:url"[^>]*>/, '')
          .replaceAll(buildOrigin, '');
      }
      app.get(route, (_req, res) => { res.type('html').send(html); });
    }
    if (siteOrigin) {
      // robots.txt is generated at build time (client/vite.config.ts); reuse it and point it at this deployment's origin.
      const builtRobots = path.join(dir, 'robots.txt');
      // Deployment artifacts are immutable: prepare the response once, off the request path.
      let robotsText: string | undefined;
      if (existsSync(builtRobots)) {
        const text = readFileSync(builtRobots, 'utf8');
        const rebased = buildOrigin ? text.replaceAll(buildOrigin, siteOrigin) : text;
        robotsText = rebased.includes('Sitemap:') ? rebased : `${rebased.trimEnd()}\n\nSitemap: ${siteOrigin}/sitemap.xml\n`;
      }
      app.get('/robots.txt', (_req, res) => {
        if (robotsText === undefined) return res.sendStatus(404);
        res.type('text/plain').send(robotsText);
      });
    }

    app.use(express.static(dir, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, file) => {
        if (file.endsWith('.html')) res.setHeader('X-Robots-Tag', 'noindex');
      }
    }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      // API and realtime paths must never receive the app shell; unknown ones are plain 404s.
      if (req.path === '/api' || req.path.startsWith('/api/') || req.path === '/socket.io' || req.path.startsWith('/socket.io/')) {
        return next(new HttpError(404, 'NOT_FOUND', 'Not found.'));
      }
      res.setHeader('X-Robots-Tag', 'noindex');
      res.sendFile(existsSync(privateShell) ? privateShell : indexFile);
    });
  }

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
      return;
    }
    const e = err as { type?: string; code?: string; constraint?: string; status?: number; message?: string };
    if (e.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } });
      return;
    }
    if (e.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } });
      return;
    }
    if (e.code === '23505' && e.constraint && CONSTRAINT_ERRORS[e.constraint]) {
      const [code, message] = CONSTRAINT_ERRORS[e.constraint]!;
      res.status(409).json({ error: { code, message } });
      return;
    }
    if (e.code === '23514' || e.code === '23502') {
      res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'The data does not satisfy a database rule.' } });
      return;
    }
    if (e.code === '23503') {
      res.status(409).json({ error: { code: 'REFERENCE_CONFLICT', message: 'A related record does not exist or is still in use.' } });
      return;
    }
    logger.error({ path: req.path, err: e.message ?? String(err) }, 'unhandled error');
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}
