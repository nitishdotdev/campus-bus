import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { clientEventSchema, routeArea } from '../lib/clientEvents.js';
import { parseBody } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import { requireAuth } from '../middleware/auth.js';

/**
 * Receives client-side error reports from signed-in users only. The global CSRF guard applies to this POST, and
 * the route itself requires a session, so anonymous callers cannot fill the logs. Each report is validated strictly
 * against fixed fields and logged with allowlisted values only. Nothing is stored in the database, and the response
 * never echoes the report back.
 */
export function clientEventsRouter(): Router {
  const router = Router();
  const perUser = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `client-event:${req.user?.id ?? 'anon'}`,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many reports. Try again shortly.' } }
  });

  router.post('/client-events', requireAuth(), perUser, (req, res) => {
    const event = parseBody(clientEventSchema, req.body);
    logger.warn(
      {
        event: 'client_event',
        kind: event.kind,
        area: routeArea(event.route),
        role: req.user!.role,
        errorName: event.errorName ?? 'none',
        revision: event.revision ?? 'unknown'
      },
      'client event'
    );
    res.sendStatus(204);
  });

  return router;
}
