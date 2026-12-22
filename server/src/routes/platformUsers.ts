import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import { deliverAccountLink, requireAccountMail } from '../services/accountLinks.js';
import type { Db } from '../db.js';
import { idParam, pagination, parseBody } from '../lib/http.js';
import { requirePlatform, requireRecentAuth } from '../middleware/auth.js';
import type { LiveHub } from '../realtime/hub.js';
import {
  accountDetail,
  createAdministrator,
  listAccounts,
  resetAccountPassword,
  revokeAccountSessions,
  setAccountStatus,
  transferMembership
} from '../services/platformUsers.js';

/** Empty query parameters are treated as absent, so the client can send every filter field. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === undefined || v === null ? undefined : v), schema.optional());

const listQuery = z.object({
  role: optional(z.enum(['student', 'driver', 'admin'])),
  collegeId: optional(z.coerce.number().int().positive()),
  status: optional(z.enum(['active', 'disabled'])),
  platform: optional(z.enum(['granted', 'none'])),
  q: optional(z.string().trim().max(80))
});

const reasonSchema = z.string().trim().min(3).max(280);

const createAdminSchema = z.strictObject({
  collegeId: z.number().int().positive(),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  fullName: z.string().trim().min(1).max(120)
});

const transferSchema = createAdminSchema.pick({ collegeId: true, email: true }).extend({
  reason: reasonSchema,
  endActiveTrips: z.boolean().optional()
});

const statusSchema = z.strictObject({
  status: z.enum(['active', 'disabled']),
  reason: reasonSchema.optional(),
  endActiveTrips: z.boolean().optional()
});

const resetSchema = z.strictObject({ reason: reasonSchema });
const revokeSchema = z.strictObject({ reason: reasonSchema.optional() });

/**
 * Account administration across every college. Reads need a platform session. Every change also needs recent
 * re-authentication (password and authenticator code, within five minutes). Only the dedicated transfer route accepts a membership destination. No route accepts a role
 * change or platform flag from the request body.
 */
export function platformUsersRouter(deps: { db: Db; hub: LiveHub; config: Config }): Router {
  const { db, hub, config } = deps;
  const router = Router();

  router.get('/users', requirePlatform(), async (req, res) => {
    const q = parseBody(listQuery, req.query);
    const { limit, offset } = pagination(req.query as Record<string, unknown>);
    res.json(await listAccounts(db, { ...q, limit, offset }));
  });

  router.get('/users/:id', requirePlatform(), async (req, res) => {
    res.json(await accountDetail(db, idParam(req.params.id)));
  });

  router.post('/users/admins', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const body = parseBody(createAdminSchema, req.body);
    const mail = requireAccountMail(config);
    const created = await createAdministrator(db, body, req.user!.id);
    await deliverAccountLink(db, mail, created.link);
    res.status(201).json({ user: created.user, emailSent: true });
  });

  router.post('/users/:id/transfer', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const body = parseBody(transferSchema, req.body);
    const result = await transferMembership(db, hub, {
      ...body, userId: idParam(req.params.id), actorId: req.user!.id
    }, config.thresholds);
    res.status(201).json(result);
  });

  router.post('/users/:id/status', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(statusSchema, req.body);
    const effects = await setAccountStatus(db, hub, {
      userId: id,
      status: body.status,
      actorId: req.user!.id,
      reason: body.reason,
      endActiveTrips: body.endActiveTrips
    }, config.thresholds);
    res.json({ ...(await accountDetail(db, id)), effects });
  });

  router.post('/users/:id/password-reset', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(resetSchema, req.body);
    const mail = requireAccountMail(config);
    const link = await resetAccountPassword(db, { userId: id, actorId: req.user!.id, reason: body.reason });
    await deliverAccountLink(db, mail, link);
    res.json({ emailSent: true });
  });

  router.post('/users/:id/sessions/revoke', requirePlatform(), requireRecentAuth(), async (req, res) => {
    const id = idParam(req.params.id);
    const body = parseBody(revokeSchema, req.body);
    const revoked = await revokeAccountSessions(db, hub, { userId: id, actorId: req.user!.id, reason: body.reason });
    res.json({ revokedSessions: revoked });
  });

  return router;
}
