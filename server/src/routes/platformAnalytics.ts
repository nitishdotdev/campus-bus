import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { fail } from '../lib/http.js';
import { requirePlatform } from '../middleware/auth.js';
import { analyticsRange, platformAnalytics } from '../services/platformAnalytics.js';
import { readScheduledFounderReport } from '../services/founderReportSchedule.js';
import { createSearchIntelligence } from '../services/searchIntelligence.js';
import { activityEnabled } from '../services/meaningfulActivity.js';

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_RANGES = 32;
const MAX_CONCURRENT_RANGES = 2;
type Snapshot = Awaited<ReturnType<typeof platformAnalytics>>;

export function platformAnalyticsRouter(
  db: Db, config: Config, readSearch = createSearchIntelligence({ env: {} }),
): Router {
  const router = Router();
  // Shared only between verified platform sessions; no tenant or per-user data is cached.
  const cache = new Map<string, { snapshot: Snapshot; expires: number }>();
  let privateReads = 0;
  const pending = new Map<string, Promise<Snapshot>>();
  const perUser = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `platform-analytics:${req.user!.id}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many analytics requests. Try again shortly.' } }
  });

  router.get('/analytics', requirePlatform(), perUser, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    if (config.analyticsExcludedAccountIds === null) {
      throw fail(503, 'ANALYTICS_CONFIG_INVALID', 'The analytics account exclusions are not configured correctly.');
    }
    const range = analyticsRange(req.query);
    // Optional engagement is linked to live consent; never cache a result or share an
    // in-flight result across requests after a user has withdrawn.
    if (activityEnabled(config)) {
      if (privateReads >= MAX_CONCURRENT_RANGES) {
        res.set('Retry-After', '3');
        throw fail(503, 'ANALYTICS_BUSY', 'Analytics is busy. Try again shortly.');
      }
      privateReads++;
      try {
        res.json(await platformAnalytics(db, range, config.analyticsExcludedAccountIds, true));
      } finally {
        privateReads--;
      }
      return;
    }
    const key = `${range.start}/${range.end}`;
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) {
      res.json(cached.snapshot);
      return;
    }

    let work = pending.get(key);
    if (!work) {
      if (pending.size >= MAX_CONCURRENT_RANGES) {
        res.set('Retry-After', '3');
        throw fail(503, 'ANALYTICS_BUSY', 'Analytics is busy. Try again shortly.');
      }
      work = platformAnalytics(db, range, config.analyticsExcludedAccountIds)
        .then((snapshot) => {
          if (cache.size >= MAX_CACHE_RANGES) cache.delete(cache.keys().next().value!);
          cache.set(key, { snapshot, expires: Date.now() + CACHE_TTL_MS });
          return snapshot;
        })
        .finally(() => pending.delete(key));
      pending.set(key, work);
    }
    res.json(await work);
  });

  router.get('/analytics/scheduled-report', requirePlatform(), perUser, async (_req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    if (!config.founderReportScheduleEnabled) {
      res.json({ status: 'off' });
      return;
    }
    const exclusions = config.analyticsExcludedAccountIds;
    if (!exclusions?.length) {
      res.json({ status: 'unavailable' });
      return;
    }
    if (privateReads >= MAX_CONCURRENT_RANGES) {
      res.set('Retry-After', '3');
      throw fail(503, 'ANALYTICS_BUSY', 'Analytics is busy. Try again shortly.');
    }
    privateReads++;
    try {
      res.json(await readScheduledFounderReport(db, exclusions, activityEnabled(config)));
    } finally {
      privateReads--;
    }
  });
  router.get('/analytics/search', requirePlatform(), perUser, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    res.json(await readSearch(req.query));
  });
  return router;
}
