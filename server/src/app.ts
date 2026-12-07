import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { migrationsDir } from './cli/migrate.js';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { LiveHub } from './realtime/hub.js';
import { rateLimitAddress, validProxyKey } from './lib/rateLimitAddress.js';
import { HttpError, fail } from './lib/http.js';
import { faultCategory, logger } from './lib/logger.js';
import { csrfGuard, loadSession, passwordChangeGate } from './middleware/auth.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { driverRouter } from './routes/driver.js';
import { chatRouter } from './routes/chat.js';
import { serviceNoticesRouter } from './routes/serviceNotices.js';
import { notificationsRouter } from './routes/notifications.js';
import { publicRouter } from './routes/public.js';

export interface RateLimits {
  /** Window for sign-in and sign-up limits (ms). */
  windowMs: number;
  /** Failed sign-in attempts allowed per account per window. */
  loginFailuresPerAccount: number;
  /** Sign-in attempts allowed per network address per window. */
  loginPerIp: number;
  /** Sign-up requests allowed per network address per window. */
  signupPerIp: number;
  /** Telemetry samples allowed per driver per minute. */
  telemetryPerMinute: number;
  /** All API requests (any route, any method) allowed per network address per minute. */
  apiPerMinuteIp: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  windowMs: 15 * 60_000,
  loginFailuresPerAccount: 5,
  loginPerIp: 60,
  signupPerIp: 20,
  telemetryPerMinute: 120,
  apiPerMinuteIp: 600
};

export interface AppOptions {
  config: Config;
  db: Db;
  hub: LiveHub;
  releaseRevision?: string;
  limits?: Partial<RateLimits>;
  /** Built client directory, served when SERVE_CLIENT=true. */
  clientDir?: string;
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
  "img-src 'self' data: https://*.tile.openstreetmap.org",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join('; ');

export function createApp(opts: AppOptions): express.Express {
  const { config, db, hub } = opts;
  const limits: RateLimits = { ...DEFAULT_RATE_LIMITS, ...opts.limits };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (config.env === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // Geolocation is needed by the driver's device on this origin only.
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
    next();
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const api = req.path === '/api' || req.path.startsWith('/api/');
    res.setHeader('Cache-Control', api ? 'no-store' : 'no-cache');
    if (!api) return next();
    const started = Date.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      // Framework route templates contain no real record IDs, query strings or credentials.
      const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
      logger.info({ requestId, method: req.method, route, status: res.statusCode, ms: Date.now() - started }, 'request');
    });
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use(cookieParser());

  const allowedOrigins = new Set(config.appOrigins);
  // Coarse per-address ceiling for the whole API. Health and readiness are exempt so
  // platform probes cannot be rate limited into a false outage.
  const apiLimiter = rateLimit({
    windowMs: 60_000,
    limit: limits.apiPerMinuteIp,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => rateLimitAddress(req, config.apiProxySecret),
    skip: (req) => req.path === '/health' || req.path === '/ready',
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a minute and try again.' } }
  });
  app.use('/api', (req, _res, next) => {
    const key = req.get('x-campusbus-proxy-key');
    if (key !== undefined && !validProxyKey(key, config.apiProxySecret)) {
      return next(fail(503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.'));
    }
    next();
  });
  app.use('/api', apiLimiter);
  app.use('/api', loadSession(db));
  app.use('/api', csrfGuard(allowedOrigins));
  app.use('/api', passwordChangeGate());

  // Separate budgets by authenticated identity, without reducing legitimate driver GPS traffic.
  const budget = (scope: string, limit: number, windowMs = 60_000, writesOnly = false) => rateLimit({
    windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    skip: (req) => !req.user || (writesOnly && ['GET', 'HEAD', 'OPTIONS'].includes(req.method)),
    keyGenerator: (req) => `${scope}:${req.user!.id}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait before trying again.' } }
  });
  app.use('/api/admin', budget('admin-write', 90, 60_000, true));
  app.get('/api/admin/reports', budget('reports', 12));
  app.post('/api/admin/users/:id/temporary-password', budget('recovery', 12, 15 * 60_000));
  app.post('/api/admin/student-invitations', budget('enrollment', 60, 15 * 60_000));
  app.post('/api/driver/incidents', budget('incident', 12));
  app.use('/api/notifications', budget('notifications', 60));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Ready only when the database answers and every migration file on disk has been applied.
  // A new release that ships a migration is not ready until the migration step has run.
  const expectedVersions = readdirSync(migrationsDir).filter((f) => /^\d{3}_.+\.sql$/.test(f));
  const expectedMigrations = expectedVersions.length;
  app.get('/api/ready', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      const table = await db.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok");
      if (!table.rows[0]?.ok) {
        res.status(503).json({ status: 'not_ready', reason: 'migrations_not_applied' });
        return;
      }
      const applied = await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM schema_migrations WHERE version = ANY($1::text[])', [expectedVersions]
      );
      if ((applied.rows[0]?.n ?? 0) < expectedMigrations) {
        res.status(503).json({ status: 'not_ready', reason: 'migrations_pending', applied: applied.rows[0]?.n ?? 0, expected: expectedMigrations });
        return;
      }
      if (opts.releaseRevision) {
        res.setHeader('X-CampusBus-Revision', opts.releaseRevision);
      }
      res.json({ status: 'ready' });
    } catch (err) {
      logger.warn({ requestId: res.locals.requestId, category: faultCategory(err) }, 'readiness check failed');
      res.status(503).json({ status: 'not_ready', reason: 'database_unavailable' });
    }
  });

  app.use('/api', publicRouter({ db, config }));
  app.use('/api', serviceNoticesRouter(db));
  app.use('/api', chatRouter({ db, config, hub }));
  app.use('/api/notifications', notificationsRouter(db, config));
  app.use('/api/auth', authRouter({ db, config, hub, limits }));
  app.use('/api/driver', driverRouter({ db, config, hub, limits }));
  app.use('/api/admin', adminRouter({ db, config, hub }));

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
    for (const page of ['how-it-works', 'about', 'privacy', 'terms', 'contact']) {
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
        html = html.replace('content="/campusbus-social.png"', `content="${siteOrigin}/campusbus-social.png"`)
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
      app.get('/robots.txt', (_req, res) => {
        res.type('text/plain').send(`User-agent: *
Disallow:

Sitemap: ${siteOrigin}/sitemap.xml
`);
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
    // Driver error messages may embed queries, inputs or connection details. Never log them.
    logger.error({ requestId: res.locals.requestId, category: faultCategory(err) }, 'unhandled error');
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}
