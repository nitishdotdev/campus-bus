import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ACQUISITION_CATALOG } from '@campusbus/shared';
import { z } from 'zod';
import type { Config } from '../config.js';
import { withTransaction, type Db } from '../db.js';
import { fail, parseBody } from '../lib/http.js';
import { requireAuth, requireSession } from '../middleware/auth.js';
import { activityEnabled, ACTIVITY_PURPOSE_VERSION } from '../services/meaningfulActivity.js';

const body = z.strictObject({ purposeVersion: z.literal(ACTIVITY_PURPOSE_VERSION) });
export function analyticsConsentRouter(db: Db, config: Config) {
 const router = Router();
 const auth = requireAuth('student', 'driver', 'admin');
 const budget = rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false,
   keyGenerator: req => 'analytics-consent:' + req.user!.id });
 const offered = (id: number) => activityEnabled(config) && !config.analyticsExcludedAccountIds?.includes(id);
 router.get('/analytics-consent', auth, budget, async (req, res) => {
   const id = req.user!.id;
   const { rows } = await db.query<{ eligible: boolean; opted_in: boolean; has_choice: boolean; excluded: boolean }>(
     'SELECT EXISTS (SELECT 1 FROM public.analytics_eligibility WHERE user_id = $1 AND attested_at <= now() AND expires_at > now()) AS eligible, ' +
     'EXISTS (SELECT 1 FROM public.analytics_consents c JOIN public.analytics_eligibility e USING(user_id) WHERE c.user_id = $1 AND c.purpose_version = $2 AND c.granted_at >= e.attested_at AND c.granted_at < e.expires_at AND e.expires_at > now()) AS opted_in, EXISTS (SELECT 1 FROM public.analytics_consents WHERE user_id = $1) AS has_choice, EXISTS (SELECT 1 FROM public.analytics_exclusions WHERE user_id = $1) AS excluded',
     [id, ACTIVITY_PURPOSE_VERSION]);
   res.set('Cache-Control', 'private, no-store').json({purposeVersion: ACTIVITY_PURPOSE_VERSION, available: offered(id) && !rows[0]!.excluded && !req.user!.platformGranted && rows[0]!.eligible, optedIn: rows[0]!.opted_in, hasStoredChoice: rows[0]!.has_choice });
 });
 router.put('/analytics-consent', auth, budget, async (req, res) => {
   parseBody(body, req.body);
   const id = req.user!.id;
   const role = req.user!.role;
   const unavailable = () => fail(403, 'ANALYTICS_UNAVAILABLE', 'Optional analytics is not available for this account.');
   if (!offered(id)) throw unavailable();
   await withTransaction(db, async client => {
     const account = await client.query(
       "SELECT u.id FROM public.users u JOIN public.colleges c ON c.id = u.college_id AND c.status = 'active' WHERE u.id = $1 AND u.role = $2 AND u.status = 'active' " +
       'AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL) FOR UPDATE OF u', [id, role]);
     if (!account.rowCount) throw unavailable();
     if ((await client.query('SELECT 1 FROM public.analytics_exclusions WHERE user_id = $1', [id])).rowCount) throw unavailable();
     const attestation = await client.query('SELECT user_id FROM public.analytics_eligibility WHERE user_id = $1 AND attested_at <= statement_timestamp() AND expires_at > statement_timestamp() FOR SHARE', [id]);
     if (!attestation.rowCount) throw unavailable();
     await client.query('DELETE FROM public.analytics_consents c USING public.analytics_eligibility e WHERE c.user_id = $1 AND e.user_id = c.user_id AND (c.purpose_version <> $2 OR c.granted_at < e.attested_at OR c.granted_at >= e.expires_at)', [id, ACTIVITY_PURPOSE_VERSION]);
     await client.query('INSERT INTO public.analytics_consents (user_id, purpose_version) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [id, ACTIVITY_PURPOSE_VERSION]);
   });
   res.set('Cache-Control', 'private, no-store').status(204).end();
 });
 router.delete('/analytics-consent', requireSession(), async (req, res) => {
   if (req.user!.scope !== 'college') throw fail(403, 'FORBIDDEN_SCOPE', 'Use your college account to withdraw.');
   const id = req.user!.id;
   await withTransaction(db, async client => {
     await client.query('SELECT id FROM public.users WHERE id = $1 FOR UPDATE', [id]);
     await client.query('DELETE FROM public.analytics_consents WHERE user_id = $1', [id]);
     await client.query('DELETE FROM public.meaningful_activity_days WHERE user_id = $1', [id]);
   });
   res.set('Cache-Control', 'private, no-store').status(204).end();
 });
  router.post('/analytics-campaign', auth, budget, async (req, res) => {
    const id = req.user!.id;
    const unavailable = () => fail(403, 'ANALYTICS_UNAVAILABLE', 'Optional analytics is not available for this account.');
    if (!offered(id) || req.user!.platformGranted) throw unavailable();
    const tag = parseBody(z.strictObject({
      source: z.enum(ACQUISITION_CATALOG.utm_source),
      medium: z.enum(ACQUISITION_CATALOG.utm_medium).optional(),
      campaign: z.enum(ACQUISITION_CATALOG.utm_campaign).optional()
    }), req.body);
    await withTransaction(db, async client => {
      await client.query("SET LOCAL statement_timeout = '700ms'");
      await client.query('SELECT id FROM public.users WHERE id = $1 FOR UPDATE', [id]);
      if ((await client.query('SELECT 1 FROM public.analytics_exclusions WHERE user_id = $1', [id])).rowCount) throw unavailable();
      const result = await client.query(`
        INSERT INTO public.analytics_campaign_attribution
          (user_id, grant_id, source, medium, campaign, first_seen_on)
        SELECT c.user_id, c.grant_id, $3, $4, $5, (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
        FROM public.analytics_consents c JOIN public.analytics_eligibility e USING (user_id)
        JOIN public.users u ON u.id = c.user_id AND u.status = 'active'
        JOIN public.colleges college ON college.id = u.college_id AND college.status = 'active'
        WHERE c.user_id = $1 AND c.purpose_version = $2
          AND c.granted_at >= e.attested_at AND e.expires_at > statement_timestamp()
          AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND p.revoked_at IS NULL)
        ON CONFLICT (user_id, grant_id) DO UPDATE SET
          source = EXCLUDED.source, medium = EXCLUDED.medium, campaign = EXCLUDED.campaign,
          first_seen_on = EXCLUDED.first_seen_on
        WHERE analytics_campaign_attribution.first_seen_on < EXCLUDED.first_seen_on - 29
        RETURNING 1`, [id, ACTIVITY_PURPOSE_VERSION, tag.source, tag.medium ?? null, tag.campaign ?? null]);
      // Repeated touches keep the first attribution, even when no row was updated.
      if (!result.rowCount) {
        const grant = await client.query(`
          SELECT 1 FROM public.analytics_consents c JOIN public.analytics_eligibility e USING (user_id)
          WHERE c.user_id = $1 AND c.purpose_version = $2
            AND c.granted_at >= e.attested_at AND e.expires_at > statement_timestamp()`, [id, ACTIVITY_PURPOSE_VERSION]);
        if (!grant.rowCount) throw unavailable();
      }
    });
    res.set('Cache-Control', 'private, no-store').status(204).end();
  });
 return router;
}
