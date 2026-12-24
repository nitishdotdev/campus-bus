import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { withTransaction, type Db } from '../db.js';
import { auditPlatform } from '../lib/audit.js';
import { fail, parseBody } from '../lib/http.js';
import { requireAuth, requirePlatform } from '../middleware/auth.js';

const category = z.enum(['bug', 'feature', 'general']);
const status = z.enum(['open', 'resolved']);
const body = z.strictObject({
  category,
  message: z.string()
    .transform(value => value.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .pipe(z.string().min(10).max(1000).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\n\t]/g, '')),
      'Remove hidden control characters from the feedback.')),
  rating: z.number().int().min(1).max(5).optional(),
});
const boundedNumber = (min: number, max: number) =>
  z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(min).max(max));
const inboxQuery = z.strictObject({
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  offset: boundedNumber(0, 10_000).optional(),
  limit: boundedNumber(1, 50).optional(),
});
const idParam = z.string().regex(/^[1-9]\d{0,15}$/).transform(Number).refine(Number.isSafeInteger);
const update = z.strictObject({ status });
const visibleFields = 'id, category, message, rating, status, created_at AS "createdAt"';
const retentionCondition = "withdrawn_at IS NULL AND created_at > now() - interval '90 days'";

export function feedbackRouter(db: Db): Router {
  const router = Router();
  const submitBudget = rateLimit({
    windowMs: 60_000,
    limit: 8,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: req => `feedback-submit:${req.user!.id}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many feedback requests. Try again shortly.' } },
  });

  router.post('/feedback', requireAuth('student', 'driver', 'admin'), submitBudget, async (req, res) => {
    const { category: kind, message, rating } = parseBody(body, req.body);
    const author = req.user!.id;
    const id = await withTransaction(db, async client => {
      // Serialize by the submitting account before checking the durable daily budget.
      await client.query('SELECT id FROM public.users WHERE id = $1 FOR UPDATE', [author]);
      const { rows } = await client.query<{ count: number }>(`
        SELECT count(*)::int FROM public.product_feedback
        WHERE submitted_by = $1 AND created_at > now() - interval '24 hours'`, [author]);
      if (rows[0]!.count >= 5) throw fail(429, 'FEEDBACK_DAILY_LIMIT', 'Feedback limit reached. Try again tomorrow.');
      const inserted = await client.query<{ id: number }>(`
        INSERT INTO public.product_feedback (submitted_by, category, message, rating)
        VALUES ($1, $2, $3, $4) RETURNING id`, [author, kind, message, rating ?? null]);
      return inserted.rows[0]!.id;
    });
    res.status(201).json({ id });
  });

  router.delete('/feedback', requireAuth('student', 'driver', 'admin'), async (req, res) => {
    // Keep the non-content rate-limit receipt until the existing retention job removes it.
    const result = await db.query(`
      UPDATE public.product_feedback SET message = NULL, rating = NULL, withdrawn_at = now()
      WHERE submitted_by = $1 AND withdrawn_at IS NULL`, [req.user!.id]);
    res.json({ deleted: result.rowCount ?? 0 });
  });

  router.get('/super-admin/feedback', requirePlatform(), async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { status: filter, offset = 0, limit = 20 } = parseBody(inboxQuery, req.query);
    const response = await withTransaction(db, async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      // Filter values only choose between trusted static SQL clauses; no user SQL is interpolated.
      const condition = filter === 'all' ? retentionCondition : `${retentionCondition} AND status = $1`;
      const filters = filter === 'all' ? [] : [filter];
      const total = await client.query<{ count: number }>(`
        SELECT count(*) FROM public.product_feedback WHERE ${condition}`, filters);
      const items = await client.query(`
        SELECT ${visibleFields} FROM public.product_feedback WHERE ${condition}
        ORDER BY created_at DESC, id DESC OFFSET $${filters.length + 1} LIMIT $${filters.length + 2}`,
      [...filters, offset, limit]);
      return { items: items.rows, total: total.rows[0]!.count, offset, limit };
    });
    res.json(response);
  });

  router.patch('/super-admin/feedback/:id', requirePlatform(), async (req, res) => {
    const id = parseBody(idParam, req.params.id);
    const changes = parseBody(update, req.body);
    const updated = await withTransaction(db, async (client) => {
      const res = await client.query<{ id: number; status: z.infer<typeof status> }>(`
        UPDATE public.product_feedback SET status = $2, updated_at = now()
        WHERE id = $1 AND ${retentionCondition} RETURNING id, status`, [id, changes.status]);
      if (!res.rowCount) throw fail(404, 'FEEDBACK_NOT_FOUND', 'Feedback entry not found.');
      await auditPlatform(client, req.user!.id, 'platform.feedback_status_updated', 'feedback', id, { status: changes.status });
      return res.rows[0]!;
    });
    res.json(updated);
  });
  return router;
}
