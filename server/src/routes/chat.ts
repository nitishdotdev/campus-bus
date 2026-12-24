import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import { collegeDb, withTransaction, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { fail, idParam, parseBody } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { isChatMember } from '../services/chat.js';
import type { LiveHub } from '../realtime/hub.js';

const CHAT_FIX = `t.status = 'active' AND t.source = 'production'
  AND bl.accuracy_m <= $1 AND bl.received_at >= now() - $2::int * interval '1 second'`;

export function chatRouter({ db: pool, config, hub }: { db: Db; config: Config; hub: LiveHub }): Router {
  const router = Router();
  const limits = [config.thresholds.poorAccuracyM, config.thresholds.liveMaxAgeS];

  router.get('/chat', requireAuth('student'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT t.id AS "tripId", b.code AS "busCode", r.name AS "routeName", u.full_name AS "driverName",
              COALESCE(${CHAT_FIX}, false) AS "live", t.status,
              (SELECT count(*)::int FROM chat_messages m
               WHERE m.trip_id = t.id AND m.hidden_at IS NULL AND m.sender_id <> $3
                 AND m.id > member.last_read_id) AS unread
         FROM trips t JOIN buses b ON b.id = t.bus_id JOIN routes r ON r.id = t.route_id
         JOIN users u ON u.id = t.driver_id LEFT JOIN bus_live bl ON bl.trip_id = t.id
         LEFT JOIN chat_members member ON member.trip_id = t.id AND member.user_id = $3
        WHERE (${CHAT_FIX}) OR member.user_id IS NOT NULL
        ORDER BY (t.status = 'active') DESC, t.id DESC LIMIT 100`, [...limits, req.user!.id]
    );
    res.json({ rooms: rows });
  });

  router.put('/chat/:id/membership', requireAuth('student'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    if (!await isChatMember(db, id, user.id)) {
      try {
        const r = await db.query(
          `INSERT INTO chat_members (trip_id, user_id)
           SELECT t.id, $4 FROM trips t JOIN bus_live bl ON bl.trip_id = t.id
           WHERE t.id = $3 AND ${CHAT_FIX}`, [...limits, id, user.id]
        );
        if (!r.rowCount) throw fail(404, 'NOT_FOUND', 'No eligible live trip was found.');
      } catch (error) {
        if ((error as { code?: string }).code !== '23505') throw error;
      }
    }
    res.sendStatus(204);
  });

  router.get('/chat/:id/messages', requireAuth('student', 'driver'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    const before = req.query.before === undefined ? null : idParam(req.query.before);
    if (user.role === 'driver') {
      const archived = await db.query("SELECT id FROM trips WHERE id = $1 AND driver_id = $2 AND status = 'ended'", [id, user.id]);
      if (!archived.rowCount) throw fail(404, 'NOT_FOUND', 'Archived chat not found.');
    } else if (!await isChatMember(db, id, user.id)) {
      throw fail(404, 'NOT_FOUND', 'Chat not found.');
    }
    const { rows } = await db.query(
      `SELECT m.id, m.body, m.created_at AS "createdAt", u.full_name AS "senderName", u.role, m.sender_id = $3 AS own
       FROM chat_messages m JOIN users u ON u.id = m.sender_id
       WHERE m.trip_id = $1 AND m.hidden_at IS NULL AND ($2::bigint IS NULL OR m.id < $2)
       ORDER BY m.id DESC LIMIT 51`, [id, before, user.id]
    );
    const messages = rows.slice(0, 50);
    res.json({ messages, nextBefore: rows.length > 50 ? messages.at(-1)?.id : null });
  });

  router.put('/chat/:id/read', requireAuth('student'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(z.strictObject({ through: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }), req.body);
    await db.query(
      `UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE trip_id = $1 AND user_id = $2
        AND EXISTS (SELECT 1 FROM chat_messages WHERE trip_id = $1 AND id = $3)`, [id, user.id, body.through]
    );
    res.sendStatus(204);
  });

  router.post('/chat/:id/messages', requireAuth('student'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    const { message } = parseBody(z.strictObject({ message: z.string().trim().min(1).max(500) }), req.body);
    await withTransaction(db, async (client) => {
      if (!await isChatMember(client, id, user.id)) throw fail(404, 'NOT_FOUND', 'Chat not found.');
      const trip = await client.query('SELECT id FROM trips WHERE id = $1 AND status = \'active\' FOR SHARE', [id]);
      if (!trip.rowCount) throw fail(409, 'CHAT_CLOSED', 'This trip has ended. Its chat is read-only.');
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      const { rows } = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM chat_messages WHERE sender_id = $1 AND created_at > now() - interval '1 minute'",
        [user.id]
      );
      if (rows[0]!.count >= 12) throw fail(429, 'RATE_LIMITED', 'Wait before sending more messages.');
      await client.query('INSERT INTO chat_messages (trip_id, sender_id, body) VALUES ($1, $2, $3)', [id, user.id, message]);
    });
    hub.publishChat(user.collegeId, id);
    res.sendStatus(201);
  });

  router.post('/chat/:id/reports', requireAuth('student'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    const body = parseBody(z.strictObject({
      messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      reason: z.string().trim().min(1).max(300)
    }), req.body);
    if (!await isChatMember(db, id, user.id)) throw fail(404, 'NOT_FOUND', 'Chat not found.');
    try {
      const r = await db.query(
        `INSERT INTO chat_reports (message_id, reporter_id, reason)
         SELECT id, $3, $4 FROM chat_messages WHERE id = $1 AND trip_id = $2 AND hidden_at IS NULL AND sender_id <> $3`,
        [body.messageId, id, user.id, body.reason]
      );
      if (!r.rowCount) throw fail(404, 'NOT_FOUND', 'Message not found.');
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
    }
    res.sendStatus(204);
  });

  router.get('/admin/chat-reports', requireAuth('admin'), async (req, res) => {
    const db = collegeDb(pool, req.user!.collegeId);
    const { rows } = await db.query(
      `SELECT r.message_id AS "messageId", m.body, r.reason, r.created_at AS "createdAt", r.reporter_id AS "reporterId"
       FROM chat_reports r JOIN chat_messages m ON m.id = r.message_id
       WHERE r.resolved_at IS NULL ORDER BY r.created_at LIMIT 100`
    );
    res.json({ reports: rows });
  });

  router.patch('/admin/chat-reports/:id', requireAuth('admin'), async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const id = idParam(req.params.id);
    const { hide } = parseBody(z.strictObject({ hide: z.boolean() }), req.body);
    const tripId = await withTransaction(db, async (client) => {
      const result = await client.query(
        'UPDATE chat_reports SET resolved_at = now() WHERE message_id = $1 AND resolved_at IS NULL', [id]
      );
      if (!result.rowCount) throw fail(404, 'NOT_FOUND', 'Open report not found.');
      let hiddenTripId: number | null = null;
      if (hide) {
        const { rows } = await client.query<{ trip_id: number }>(
          'UPDATE chat_messages SET hidden_at = now() WHERE id = $1 RETURNING trip_id', [id]
        );
        hiddenTripId = rows[0]?.trip_id ?? null;
      }
      await audit(client, user.id, hide ? 'chat.message_hidden' : 'chat.report_dismissed', 'chat_message', id, { hide });
      return hiddenTripId;
    });
    if (tripId !== null) hub.publishChat(user.collegeId, tripId);
    res.sendStatus(204);
  });
  return router;
}
