import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { clientEventSchema, safeRoute, scrubMessage } from '../lib/clientEvents.js';
import { parseBody } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import { requireAuth } from '../middleware/auth.js';

/**
 * Receives client-side error reports from signed-in users. Anonymous callers are refused, so the endpoint cannot be
 * used to fill the logs. Each report is limited per user, validated strictly and logged only after scrubbing.
 * Nothing is stored in the database.
 */
export function clientEventsRouter(): Router {
  const router = Router();
  const perUser = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `client-event:${req.user?.id ?? 'anon'}`
  });

  router.post('/client-events', requireAuth(), perUser, (req, res) => {
    const event = parseBody(clientEventSchema, req.body);
    logger.warn(
      {
        event: 'client_event',
        kind: event.kind,
        route: safeRoute(event.route),
        role: req.user!.role,
        revision: event.revision ?? 'unknown',
        message: event.message ? scrubMessage(event.message) : undefined
      },
      'client event'
    );
    res.sendStatus(204);
  });

  return router;
}
