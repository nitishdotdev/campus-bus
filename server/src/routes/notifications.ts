import { Router } from 'express';
import { z } from 'zod';
import { haversineMeters } from '@campusbus/shared';
import { collegeDb, withTransaction, type Db, type Queryable } from '../db.js';
import type { Config } from '../config.js';
import { parseBody } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

const schema = z.strictObject({ trips: z.boolean(), service: z.boolean(), announcements: z.boolean(), chat: z.boolean() });
type Preferences = z.infer<typeof schema>;
const defaults: Preferences = { trips: true, service: true, announcements: true, chat: true };
interface Notification {
  key: string;
  title: string;
  detail: string;
  href: string;
}

async function preferences(db: Queryable, userId: number): Promise<Preferences> {
  const { rows } = await db.query<Preferences>(
    `SELECT trip_updates AS trips, service_updates AS service, announcement_updates AS announcements, chat_updates AS chat
     FROM notification_preferences WHERE user_id = $1`, [userId]
  );
  return rows[0] ?? defaults;
}

export function notificationsRouter(pool: Db, config: Config): Router {
  const router = Router();
  router.use(requireAuth('student'));

  router.get('/preferences', async (req, res) => {
    const user = req.user!;
    res.json({ preferences: await preferences(collegeDb(pool, user.collegeId), user.id) });
  });

  router.put('/preferences', async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const body = parseBody(schema, req.body);
    await withTransaction(db, async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      await client.query('DELETE FROM notification_preferences WHERE user_id = $1', [user.id]);
      await client.query('INSERT INTO notification_preferences (user_id, trip_updates, service_updates, announcement_updates, chat_updates) VALUES ($1, $2, $3, $4, $5)',
        [user.id, body.trips, body.service, body.announcements, body.chat]);
    });
    res.json({ preferences: body });
  });

  router.get('/', async (req, res) => {
    const user = req.user!;
    const db = collegeDb(pool, user.collegeId);
    const settings = await preferences(db, user.id);
    const items: Notification[] = [];
    const follows = `(EXISTS (SELECT 1 FROM saved_routes s WHERE s.route_id = r.id AND s.user_id = $1)
       OR EXISTS (SELECT 1 FROM boarding_preferences p WHERE p.route_id = r.id AND p.user_id = $1))`;

    if (settings.trips) {
      const { rows } = await db.query<{
        trip_id: number; bus_id: number; code: string; route_id: number; name: string;
        lat: number | null; lng: number | null; stop_id: number | null; stop_name: string | null;
        stop_lat: number; stop_lng: number;
      }>(`SELECT t.id AS trip_id, t.bus_id, b.code, r.id AS route_id, r.name,
            CASE WHEN bl.received_at >= now() - $2::int * interval '1 second' AND bl.accuracy_m <= $3 THEN bl.lat END AS lat,
            bl.lng, stop.id AS stop_id, stop.name AS stop_name, stop.lat AS stop_lat, stop.lng AS stop_lng
          FROM trips t JOIN routes r ON r.id = t.route_id JOIN buses b ON b.id = t.bus_id
          LEFT JOIN bus_live bl ON bl.trip_id = t.id AND bl.trip_active
          LEFT JOIN boarding_preferences p ON p.user_id = $1 AND p.route_id = r.id
          LEFT JOIN stops stop ON stop.id = p.stop_id AND stop.position = bl.next_stop_index
          WHERE r.status = 'active' AND t.status = 'active' AND t.source = 'production' AND ${follows}
          ORDER BY t.started_at DESC LIMIT 20`, [user.id, config.thresholds.liveMaxAgeS, config.thresholds.poorAccuracyM]);
      for (const trip of rows) {
        const href = `/student?route=${trip.route_id}&bus=${trip.bus_id}#live-panel`;
        if (trip.stop_id !== null && trip.lat !== null && trip.lng !== null
          && haversineMeters({ lat: trip.lat, lng: trip.lng }, { lat: trip.stop_lat, lng: trip.stop_lng }) <= 500) {
          items.push({ key: `boarding:${trip.trip_id}:${trip.stop_id}`, title: `${trip.code} is approaching your stop`, detail: trip.stop_name!, href });
        }
        items.push({ key: `trip:${trip.trip_id}`, title: `${trip.code} started its trip`, detail: trip.name, href });
      }
    }

    if (settings.service) {
      const notices = await db.query<{ id: number; name: string; note: string; status: string }>(
        `SELECT n.id, r.name, n.note, n.status FROM service_notices n JOIN routes r ON r.id = n.route_id
         WHERE n.service_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date AND n.service_date < (now() AT TIME ZONE 'Asia/Kolkata')::date + 7
           AND r.status = 'active' AND ${follows} ORDER BY n.service_date LIMIT 20`, [user.id]
      );
      for (const n of notices.rows) {
        items.push({ key: `service:${n.id}`, title: `${n.name} · ${n.status}`, detail: n.note, href: '/student/schedules' });
      }
      const changes = await db.query<{ id: number; name: string; route_id: number }>(
        `SELECT e.id, r.name, r.id AS route_id FROM audit_events e JOIN routes r ON r.id::text = e.entity_id
         WHERE e.entity = 'route' AND e.action IN ('route.updated', 'route.stops_replaced', 'route.schedules_replaced')
           AND e.created_at >= now() - interval '2 days' AND ${follows}
         ORDER BY e.id DESC LIMIT 10`, [user.id]
      );
      for (const change of changes.rows) {
        items.push({ key: `route:${change.id}`, title: `${change.name} was updated`, detail: 'Check the route and departure details.', href: `/student/routes/${change.route_id}` });
      }
    }

    if (settings.announcements) {
      const alerts = await db.query<{ id: number; title: string }>(
        `SELECT a.id, a.title FROM announcements a
         WHERE a.published AND a.archived_at IS NULL AND a.severity = 'alert' AND (a.expires_at IS NULL OR a.expires_at > now())
           AND NOT EXISTS (SELECT 1 FROM announcement_reads ar WHERE ar.user_id = $1 AND ar.announcement_id = a.id)
         ORDER BY a.id DESC LIMIT 10`, [user.id]
      );
      for (const alert of alerts.rows) items.push({ key: `alert:${alert.id}`, title: alert.title, detail: 'Important campus announcement', href: '/student/announcements' });
    }

    if (settings.chat) {
      const chat = await db.query<{ trip_id: number; latest: number; count: number; code: string }>(
        `SELECT m.trip_id, max(m.id) AS latest, count(*)::int AS count, b.code
         FROM chat_members member JOIN chat_messages m ON m.trip_id = member.trip_id JOIN trips t ON t.id = m.trip_id
         JOIN buses b ON b.id = t.bus_id WHERE member.user_id = $1 AND m.id > member.last_read_id
           AND m.sender_id <> $1 AND m.hidden_at IS NULL
         GROUP BY m.trip_id, b.code ORDER BY max(m.id) DESC LIMIT 10`, [user.id]
      );
      for (const room of chat.rows) {
        items.push({ key: `chat:${room.latest}`, title: `${room.code} chat`, detail: `${room.count} unread`, href: `/student/chat?trip=${room.trip_id}` });
      }
    }
    res.json({ items });
  });

  return router;
}
