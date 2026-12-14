import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { Config } from '../config.js';
import { withTransaction, type Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { auditPlatform } from '../lib/audit.js';
import { z } from 'zod';
import { requirePlatform, requireRecentAuth } from '../middleware/auth.js';
import { analyticsRange, platformAnalytics } from '../services/platformAnalytics.js';
import { readScheduledFounderReport } from '../services/founderReportSchedule.js';
import { createSearchIntelligence } from '../services/searchIntelligence.js';
import { activityEnabled } from '../services/meaningfulActivity.js';

const MAX_CONCURRENT_RANGES = 2;
const exclusionReason = z.enum(['test', 'demo', 'synthetic', 'smoke', 'internal']);
const exclusionBody = z.strictObject({ reason: exclusionReason });
const accountId = z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).refine(Number.isSafeInteger);

export function platformAnalyticsRouter(
  db: Db, config: Config, readSearch = createSearchIntelligence({ env: {} }),
): Router {
  const router = Router();
  // Never cache a snapshot across policy changes or consent withdrawal.
  let privateReads = 0;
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
    if (config.env === 'production' && !config.analyticsExcludedAccountIds?.length) {
      throw fail(503, 'ANALYTICS_EXCLUSION_FLOOR_MISSING', 'CampusBus growth totals are unavailable until production test-account exclusions are configured.');
    }
    const range = analyticsRange(req.query);
    if (privateReads >= MAX_CONCURRENT_RANGES) {
      res.set('Retry-After', '3');
      throw fail(503, 'ANALYTICS_BUSY', 'Analytics is busy. Try again shortly.');
    }
    privateReads++;
    try {
      res.json(await platformAnalytics(db, range, config.analyticsExcludedAccountIds, activityEnabled(config)));
    } finally {
      privateReads--;
    }
  });

  router.get('/analytics/exclusions', requirePlatform(), perUser, async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const floor = config.analyticsExcludedAccountIds ?? [];
    const policy = await db.query<{ accountId: number; reason: z.infer<typeof exclusionReason>; updatedAt: Date }>(
      'SELECT user_id AS "accountId", reason, updated_at AS "updatedAt" FROM public.analytics_exclusions ORDER BY user_id'
    );
    const items = [
      ...floor.map(id => ({ accountId: id, reason: 'test', source: 'environment', updatedAt: null })),
      ...policy.rows.filter(row => !floor.includes(row.accountId)).map(row => ({ ...row, source: 'policy' }))
    ];
    res.json({ configured: floor.length > 0, items });
  });

  async function changeExclusion(id: number, actor: number, reason: z.infer<typeof exclusionReason> | null) {
    if (config.analyticsExcludedAccountIds === null) {
      throw fail(503, 'ANALYTICS_CONFIG_INVALID', 'The analytics account exclusions are not configured correctly.');
    }
    if (config.analyticsExcludedAccountIds?.includes(id)) {
      throw fail(409, 'ANALYTICS_EXCLUSION_IMMUTABLE', 'An environment safety exclusion cannot be changed here.');
    }
    await withTransaction(db, async client => {
      const account = await client.query('SELECT id FROM public.users WHERE id = $1 FOR UPDATE', [id]);
      if (!account.rowCount) throw fail(404, 'ANALYTICS_ACCOUNT_NOT_FOUND', 'Account not found.');
      const current = await client.query<{ reason: string }>('SELECT reason FROM public.analytics_exclusions WHERE user_id = $1', [id]);
      const previous = current.rows[0]?.reason ?? null;
      if (previous === reason) return;
      if (reason === null) {
        await client.query('DELETE FROM public.analytics_exclusions WHERE user_id = $1', [id]);
      } else {
        await client.query(`
          INSERT INTO public.analytics_exclusions (user_id, reason) VALUES ($1, $2)
          ON CONFLICT (user_id) DO UPDATE SET reason = EXCLUDED.reason, updated_at = clock_timestamp()`, [id, reason]);
        // Cascades consent-linked campaign, feature and activity; explicitly remove legacy days.
        await client.query('DELETE FROM public.analytics_consents WHERE user_id = $1', [id]);
        await client.query('DELETE FROM public.meaningful_activity_days WHERE user_id = $1', [id]);
      }
      await client.query(`
        INSERT INTO public.analytics_exclusion_audit (subject_account_id, actor_account_id, previous_reason, new_reason)
        VALUES ($1, $2, $3, $4)`, [id, actor, previous, reason]);
      await auditPlatform(client, actor, 'analytics.exclusion_changed', 'user', id, { from: previous, to: reason });
    });
  }

  router.put('/analytics/exclusions/:accountId', requirePlatform(), perUser, requireRecentAuth(), async (req, res) => {
    await changeExclusion(parseBody(accountId, req.params.accountId), req.user!.id, parseBody(exclusionBody, req.body).reason);
    res.set('Cache-Control', 'private, no-store').status(204).end();
  });
  router.delete('/analytics/exclusions/:accountId', requirePlatform(), perUser, requireRecentAuth(), async (req, res) => {
    await changeExclusion(parseBody(accountId, req.params.accountId), req.user!.id, null);
    res.set('Cache-Control', 'private, no-store').status(204).end();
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
