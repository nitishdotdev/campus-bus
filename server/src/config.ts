import { parseMfaKey } from './lib/mfaSecrets.js';
import { z } from 'zod';

const bool = (d: 'true' | 'false') => z.enum(['true', 'false']).default(d).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: z.enum(['disable', 'require']).default('disable'),
  TENANT_DATABASE_URL: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().regex(/^postgres(ql)?:\/\//, 'Expected a PostgreSQL URL').optional()
  ),
  // Owner-provisioned PostgreSQL logins, one per college. The operator may
  // provide a single bound login through TENANT_DATABASE_URL for one college.
  TENANT_DATABASE_URLS: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().transform((value, ctx) => {
      try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        const entries = Object.entries(parsed);
        if (!entries.length || entries.some(([id, url]) => !/^[1-9]\d*$/.test(id) ||
            !Number.isSafeInteger(Number(id)) || typeof url !== 'string' || !/^postgres(ql)?:\/\//.test(url))) throw new Error();
        return parsed as Record<string, string>;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Expected a nonempty JSON object of college IDs and PostgreSQL URLs' });
        return z.NEVER;
      }
    }).optional()
  ),
  // Optional non-pooled connection for LISTEN/NOTIFY. Unset means the listener uses the main URL
  // with the pooler suffix removed, which is how Neon exposes its direct endpoint.
  DATABASE_DIRECT_URL: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_DIRECT_URL must be a postgres:// URL').optional()
  ),
  APP_ORIGINS: z.string().default('http://localhost:5173,http://localhost:4000'),
  PUBLIC_SITE_ORIGIN: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().regex(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/, 'PUBLIC_SITE_ORIGIN must be a public HTTPS origin without a trailing slash').optional()
  ),
  GEOAPIFY_API_KEY: z.string().trim().max(256).optional(),
  ROUTE_BUILDER_PHOTON_ORIGIN: z.string().optional(),
  ROUTE_BUILDER_GEOCODER_ORIGIN: z.string().optional(),
  ROUTE_BUILDER_ROUTER_ORIGIN: z.string().optional(),
  SERVE_CLIENT: bool('false'),
  API_PROXY_SECRET: z.preprocess((value) => value === '' ? undefined : value, z.string().min(32).optional()),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  SESSION_TTL_HOURS: z.coerce.number().min(1).max(168).default(12),
  COOKIE_SECURE: bool('false'),
  TRACKING_LIVE_MAX_AGE_S: z.coerce.number().min(1).default(15),
  TRACKING_STALE_AFTER_S: z.coerce.number().min(2).default(60),
  GEOFENCE_RADIUS_M: z.coerce.number().min(5).max(500).default(50),
  GEOFENCE_DWELL_MS: z.coerce.number().min(0).max(120_000).default(5000),
  GEOFENCE_MAX_ACCURACY_M: z.coerce.number().min(1).max(500).default(50),
  TELEMETRY_RETENTION_DAYS: z.coerce.number().min(1).max(365).default(7),
  // Sign-in limits count failed attempts only. A campus behind one address shares the per-address
  // budget, so the defaults are sized from the local load test (server/test/loginLoad.test.ts).
  LOGIN_FAILURES_PER_ACCOUNT: z.coerce.number().int().min(1).max(50).default(5),
  LOGIN_FAILURES_PER_ADDRESS: z.coerce.number().int().min(10).max(5000).default(200),
  LOGIN_WINDOW_MINUTES: z.coerce.number().int().min(1).max(240).default(15),
  ALLOW_SIMULATED_GPS: bool('false'),
  // Read only by the development seed. There is no default: an unset value makes the seed refuse to run.
  // An empty value (as in .env.example) means unset.
  DEMO_PASSWORD: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(50).default(10),
  // Runtime secret that encrypts platform TOTP secrets and keys recovery-code hashes. Never stored in the database.
  ACCOUNT_MAIL_API_KEY: z.preprocess((v) => v === '' ? undefined : v, z.string().min(1).optional()),
  ACCOUNT_MAIL_FROM: z.preprocess((v) => v === '' ? undefined : v, z.email().optional()),
  ACCOUNT_MAIL_ORIGIN: z.preprocess((v) => v === '' ? undefined : v, z.url().optional()),
  PASSWORD_RECOVERY_KEY: z.preprocess((v) => v === '' ? undefined : v, z.string().min(32).optional()),
  PLATFORM_MFA_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional())
});

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  tenantDatabaseUrl?: string;
  tenantDatabaseUrls?: Record<string, string>;
  databaseSsl: boolean;
  databaseDirectUrl?: string;
  databasePoolMax: number;
  appOrigins: string[];
  publicSiteOrigin?: string;
  serveClient: boolean;
  trustProxy: number;
  apiProxySecret?: string;
  sessionTtlMs: number;
  cookieSecure: boolean;
  thresholds: { liveMaxAgeS: number; staleAfterS: number; poorAccuracyM: number };
  geofence: { radiusM: number; dwellMs: number; maxAccuracyM: number };
  telemetryRetentionDays: number;
  loginFailuresPerAccount: number;
  loginFailuresPerAddress: number;
  loginWindowMs: number;
  simulatedGpsAllowed: boolean;
  demoPassword: string | undefined;
  /** 32-byte key for platform MFA. Undefined means platform sign-in is refused with a configuration error. */
  platformMfaKey: Buffer | undefined;
  /** Dedicated HMAC key for student/driver password recovery OTPs. Never reuses proxy or mail keys. */
  passwordRecoveryKey?: string;
  routeBuilder?: { geoapifyKey?: string; photonOrigin?: string; geocoderOrigin?: string; routerOrigin?: string };
  accountMail?: { apiKey: string; from: string; origin: string };
  /** undefined: not configured; null: invalid; neither state affects the core app. */
  analyticsExcludedAccountIds?: readonly number[] | null;
  analyticsActivityEnabled?: boolean;
  founderReportScheduleEnabled?: boolean;
}

const CAMPUSBUS_PRODUCTION_ORIGIN = 'https://campus-bus-klef.onrender.com';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

// Only an operator can select these destinations. A licensed gateway can front a provider requiring a key.
function routeProviderOrigin(value: string | undefined, key: string, production: boolean): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const publicDemos = ['nominatim.openstreetmap.org', 'router.project-osrm.org', 'photon.komoot.io', 'photon.komoot.de'];
    if ((url.protocol === 'https:' || (!production && url.protocol === 'http:' && LOOPBACK.has(host))) &&
        /^https?:\/\/(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::[0-9]+)?\/?$/i.test(value) &&
        !publicDemos.some((demo) => host === demo || host.endsWith(`.${demo}`))) return url.origin;
  } catch { /* Do not include the supplied value: it could contain a credential. */ }
  throw new Error(`Invalid configuration: ${key} must be a private or licensed provider origin without credentials, path, query or fragment; HTTPS is required except for local development.`);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Production must fail closed. Each rule states the risk it prevents. Loopback is
 * allowed only so a production build can be smoke-tested on one machine.
 */
export function assertProductionSettings(e: z.infer<typeof schema>, databaseSsl: boolean): void {
  assertProductionPlaneSettings(e, databaseSsl, 'platform');
}

function assertProductionPlaneSettings(e: z.infer<typeof schema>, databaseSsl: boolean, plane: 'platform' | 'tenant'): void {
  const problems: string[] = [];
  if (!e.COOKIE_SECURE) problems.push('COOKIE_SECURE must be true (session cookies must not travel over plain HTTP)');
  // Without the shared secret the backend cannot tell a proxied request from a direct one, so every
  // student behind the proxy would share one rate-limit budget.
  if (!e.API_PROXY_SECRET) problems.push('API_PROXY_SECRET must be set (the backend cannot verify the Vercel proxy without it)');
  if (e.DEMO_PASSWORD !== undefined) problems.push('DEMO_PASSWORD must be unset in production (demo accounts are never created there)');
  if (plane === 'platform' && !e.PLATFORM_MFA_KEY) problems.push('PLATFORM_MFA_KEY must be set (platform administration cannot run without it)');
  if (e.ALLOW_SIMULATED_GPS) problems.push('ALLOW_SIMULATED_GPS must be false in production (simulated positions are not real tracking)');
  const dbHost = hostOf(e.DATABASE_URL);
  if (!databaseSsl && !(dbHost && LOOPBACK.has(dbHost))) {
    problems.push('DATABASE_SSL must be "require" for a remote production database (for example Neon)');
  }
  for (const origin of e.APP_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)) {
    let u: URL;
    try {
      u = new URL(origin);
    } catch {
      problems.push(`APP_ORIGINS entry is not a URL: ${origin}`);
      continue;
    }
    const loopback = LOOPBACK.has(u.hostname);
    if (u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) {
      problems.push(`APP_ORIGINS entry must use https: ${origin}`);
    }
  }
  if (problems.length > 0) throw new Error(`Invalid production configuration: ${problems.join('; ')}`);
}

function analyticsExclusions(value: string | undefined): readonly number[] | undefined | null {
  if (!value?.trim()) return undefined;
  if (value.length > 4_096) return null;
  const parts = value.split(',').map((item) => item.trim());
  if (parts.length > 100 || parts.some((id) => !/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    return null;
  }
  return [...new Set(parts.map(Number))];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadPlaneConfig(env, 'platform');
}

/** Explicit entrypoint for a worker with only its one tenant login. The caller
 * must also enforce process/OS isolation; this parser fails closed on any
 * accidentally inherited control-plane configuration. */
export function loadTenantConfig(env: NodeJS.ProcessEnv): Config {
  const forbidden = ['MIGRATION_DATABASE_URL', 'TENANT_DATABASE_URL', 'TENANT_DATABASE_URLS',
    'DATABASE_DIRECT_URL', 'PLATFORM_MFA_KEY', 'PASSWORD_RECOVERY_KEY',
    'ACCOUNT_MAIL_API_KEY', 'ACCOUNT_MAIL_FROM', 'ACCOUNT_MAIL_ORIGIN', 'DEMO_PASSWORD'];
  if (forbidden.some(key => Boolean(env[key]))) {
    throw new Error('Tenant worker received forbidden control-plane configuration');
  }
  return loadPlaneConfig(env, 'tenant');
}

function loadPlaneConfig(env: NodeJS.ProcessEnv, plane: 'platform' | 'tenant'): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const e = parsed.data;
  if (e.TRACKING_STALE_AFTER_S <= e.TRACKING_LIVE_MAX_AGE_S) {
    throw new Error('Invalid configuration: TRACKING_STALE_AFTER_S must be greater than TRACKING_LIVE_MAX_AGE_S');
  }
  const appOrigins = e.APP_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
  if (e.PUBLIC_SITE_ORIGIN && !appOrigins.includes(e.PUBLIC_SITE_ORIGIN)) {
    throw new Error('Invalid configuration: PUBLIC_SITE_ORIGIN must also be listed in APP_ORIGINS');
  }
  const mailValues = [e.ACCOUNT_MAIL_API_KEY, e.ACCOUNT_MAIL_FROM, e.ACCOUNT_MAIL_ORIGIN];
  if (mailValues.some(Boolean) && !mailValues.every(Boolean)) {
    throw new Error('Invalid configuration: ACCOUNT_MAIL_API_KEY, ACCOUNT_MAIL_FROM and ACCOUNT_MAIL_ORIGIN must be configured together');
  }
  if (e.ACCOUNT_MAIL_ORIGIN && (!appOrigins.includes(e.ACCOUNT_MAIL_ORIGIN) ||
      (e.NODE_ENV === 'production' && !e.ACCOUNT_MAIL_ORIGIN.startsWith('https://')))) {
    throw new Error('Invalid configuration: ACCOUNT_MAIL_ORIGIN must be an allowed browser origin and use HTTPS in production');
  }
  const production = e.NODE_ENV === 'production';
  const publicSiteOrigin = e.PUBLIC_SITE_ORIGIN ??
    appOrigins.find((origin) => origin === CAMPUSBUS_PRODUCTION_ORIGIN);
  const cookieSecure = production ? true : e.COOKIE_SECURE;
  const databaseSsl = e.DATABASE_SSL === 'require';
  if (production) assertProductionPlaneSettings(e, databaseSsl, plane);
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    tenantDatabaseUrl: e.TENANT_DATABASE_URL,
    tenantDatabaseUrls: e.TENANT_DATABASE_URLS,
    databaseSsl,
    databaseDirectUrl: e.DATABASE_DIRECT_URL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    appOrigins,
    publicSiteOrigin: production ? publicSiteOrigin : undefined,
    serveClient: e.SERVE_CLIENT,
    trustProxy: e.TRUST_PROXY,
    apiProxySecret: e.API_PROXY_SECRET,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3_600_000,
    cookieSecure,
    thresholds: {
      liveMaxAgeS: e.TRACKING_LIVE_MAX_AGE_S,
      staleAfterS: e.TRACKING_STALE_AFTER_S,
      poorAccuracyM: 50
    },
    geofence: { radiusM: e.GEOFENCE_RADIUS_M, dwellMs: e.GEOFENCE_DWELL_MS, maxAccuracyM: e.GEOFENCE_MAX_ACCURACY_M },
    telemetryRetentionDays: e.TELEMETRY_RETENTION_DAYS,
    loginFailuresPerAccount: e.LOGIN_FAILURES_PER_ACCOUNT,
    loginFailuresPerAddress: e.LOGIN_FAILURES_PER_ADDRESS,
    loginWindowMs: e.LOGIN_WINDOW_MINUTES * 60_000,
    // Simulated GPS is a development aid only; it is forced off in production.
    simulatedGpsAllowed: !production && e.ALLOW_SIMULATED_GPS,
    demoPassword: e.DEMO_PASSWORD,
    platformMfaKey: parseMfaKey(e.PLATFORM_MFA_KEY),
    passwordRecoveryKey: e.PASSWORD_RECOVERY_KEY,
    routeBuilder: {
      ...(e.GEOAPIFY_API_KEY ? { geoapifyKey: e.GEOAPIFY_API_KEY } : {}),
      photonOrigin: routeProviderOrigin(e.ROUTE_BUILDER_PHOTON_ORIGIN, 'ROUTE_BUILDER_PHOTON_ORIGIN', production),
      geocoderOrigin: routeProviderOrigin(e.ROUTE_BUILDER_GEOCODER_ORIGIN, 'ROUTE_BUILDER_GEOCODER_ORIGIN', production),
      routerOrigin: routeProviderOrigin(e.ROUTE_BUILDER_ROUTER_ORIGIN, 'ROUTE_BUILDER_ROUTER_ORIGIN', production)
    },
    analyticsExcludedAccountIds: analyticsExclusions(env.ANALYTICS_EXCLUDED_ACCOUNT_IDS),
    analyticsActivityEnabled: env.ANALYTICS_ACTIVITY_ENABLED === 'true',
    founderReportScheduleEnabled: env.FOUNDER_REPORT_SCHEDULE_ENABLED === 'true',
    accountMail: e.ACCOUNT_MAIL_API_KEY && e.ACCOUNT_MAIL_FROM && e.ACCOUNT_MAIL_ORIGIN
      ? { apiKey: e.ACCOUNT_MAIL_API_KEY, from: e.ACCOUNT_MAIL_FROM, origin: e.ACCOUNT_MAIL_ORIGIN }
      : undefined
  };
}
