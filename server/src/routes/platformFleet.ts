import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { FreshnessThresholds } from '@campusbus/shared';
import type { Db } from '../db.js';
import { fail } from '../lib/http.js';
import { issueSocketTicket } from '../lib/socketTickets.js';
import { requirePlatform } from '../middleware/auth.js';
import { platformFleetSnapshot } from '../services/live.js';

export function platformFleetRouter(db: Db, thresholds: FreshnessThresholds): Router {
  const router = Router();
  router.use(['/fleet', '/socket-ticket'], requirePlatform());
  const socketTickets = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `platform-socket:${req.user!.id}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many live connection attempts. Try again shortly.' } }
  });

  router.post('/socket-ticket', socketTickets, async (req, res) => {
    const origin = req.get('origin');
    if (!origin) throw fail(403, 'FORBIDDEN_ORIGIN', 'A browser origin is required.');
    const ticket = await issueSocketTicket(db, req.user!.sessionTokenHash, origin, 'platform');
    if (!ticket) throw fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    res.status(201).json({ ticket });
  });

  router.get('/fleet', async (_req, res) => {
    res.json(await platformFleetSnapshot(db, thresholds));
  });

  router.get('/fleet/catalog', async (_req, res) => {
    const [colleges, buses, routes] = await Promise.all([
      db.query('SELECT id, name, status FROM colleges ORDER BY name, id'),
      db.query('SELECT id, college_id AS "collegeId" FROM buses WHERE archived_at IS NULL ORDER BY id'),
      db.query('SELECT id, college_id AS "collegeId", code, name FROM routes ORDER BY code, id')
    ]);
    res.json({ colleges: colleges.rows, buses: buses.rows, routes: routes.rows });
  });

  return router;
}
