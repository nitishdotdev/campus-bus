import { DEFAULT_THRESHOLDS, type BusLive } from '@campusbus/shared';
import { ApiError, type DemoTransport } from '../lib/api';
import { DEMO_ANNOUNCEMENTS, DEMO_CAMPUS, DEMO_ROUTES, DEMO_SERVICE_NOTICES, type DemoRouteFixture } from './fixtures';
import { demoBusStates } from './simulator';
import {
  announcementCreatedAt, currentWorkspace, isDemoExpired, type DemoMessage, type DemoNotificationPreferences, type DemoWorkspace
} from './store';

// Demo transport: answers the Student dashboard's API calls from the visitor's in-memory workspace.
// It never sends a request to the network. Unknown paths fail closed with DEMO_UNSUPPORTED, so an
// endpoint that is not implemented here cannot reach a real service by accident.

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Handler = (ctx: { workspace: DemoWorkspace; params: string[]; body: unknown; nowMs: number }) => unknown;

interface Route {
  method: Method;
  pattern: RegExp;
  handler: Handler;
}

const MAX_MESSAGE_LENGTH = 500;

function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}

function bodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) fail(400, 'INVALID_INPUT', 'The request body is not valid.');
  return body as Record<string, unknown>;
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) fail(400, 'INVALID_INPUT', `${label} must be a positive whole number.`);
  return value;
}

function findRoute(routeId: number): DemoRouteFixture | undefined {
  return DEMO_ROUTES.find((route) => route.id === routeId);
}

function liveBuses(ctx: { workspace: DemoWorkspace; nowMs: number }, routeId?: number): BusLive[] {
  return demoBusStates(ctx.workspace.startedAt, ctx.nowMs, routeId);
}

function serviceDate(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(nowMs);
}

function unreadCount(workspace: DemoWorkspace, tripId: number): number {
  const list = workspace.messagesByTrip.get(tripId) ?? [];
  const lastRead = workspace.lastReadMessageIdByTrip.get(tripId) ?? 0;
  return list.filter((message) => message.id > lastRead && !message.own).length;
}

function chatRooms(ctx: { workspace: DemoWorkspace; nowMs: number }) {
  return demoBusStates(ctx.workspace.startedAt, ctx.nowMs)
    .filter((bus) => bus.tripActive && bus.tripId !== null)
    .map((bus) => {
      const route = findRoute(bus.routeId ?? -1);
      const driver = bus.driverName ?? 'Driver';
      return {
        tripId: bus.tripId as number,
        busCode: bus.busCode,
        routeName: route?.name ?? 'Demo route',
        driverName: driver,
        status: 'active' as const,
        live: true,
        unread: unreadCount(ctx.workspace, bus.tripId as number)
      };
    });
}

function requireActiveTrip(ctx: { workspace: DemoWorkspace; nowMs: number }, tripId: number) {
  const trip = demoBusStates(ctx.workspace.startedAt, ctx.nowMs).find((bus) => bus.tripActive && bus.tripId === tripId);
  if (!trip) fail(404, 'NOT_FOUND', 'That trip is not running in the demo.');
  return trip;
}

function toMessage(message: DemoMessage) {
  return { ...message };
}

const ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/api\/config$/, handler: () => ({ thresholds: DEFAULT_THRESHOLDS }) },
  { method: 'GET', pattern: /^\/api\/campus$/, handler: () => ({ campus: DEMO_CAMPUS }) },
  {
    method: 'GET',
    pattern: /^\/api\/routes$/,
    handler: () => ({
      routes: DEMO_ROUTES.map((route) => ({
        id: route.id,
        code: route.code,
        name: route.name,
        status: 'active',
        stops: route.stops.map((stop, position) => ({ ...stop, position })),
        schedules: route.schedules.map((schedule) => ({ ...schedule, arrivalTime: null }))
      }))
    })
  },
  {
    method: 'GET',
    pattern: /^\/api\/buses$/,
    handler: ({ nowMs, workspace }) => ({ buses: liveBuses({ workspace, nowMs }), serverTime: new Date(nowMs).toISOString() })
  },
  {
    method: 'GET',
    pattern: /^\/api\/routes\/(\d+)\/live$/,
    handler: ({ params, nowMs, workspace }) => {
      const routeId = positiveInt(Number(params[0]), 'Route');
      if (!findRoute(routeId)) fail(404, 'NOT_FOUND', 'That route is not part of the demo.');
      return { buses: liveBuses({ workspace, nowMs }, routeId), serverTime: new Date(nowMs).toISOString() };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/announcements$/,
    handler: ({ nowMs }) => ({
      items: DEMO_ANNOUNCEMENTS.map(({ ageMinutes, ...item }) => ({ ...item, createdAt: announcementCreatedAt(ageMinutes, nowMs) }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    })
  },
  { method: 'GET', pattern: /^\/api\/announcement-reads$/, handler: ({ workspace }) => ({ ids: [...workspace.readAnnouncementIds] }) },
  {
    method: 'PUT',
    pattern: /^\/api\/announcement-reads$/,
    handler: ({ body, workspace }) => {
      const ids = bodyObject(body).ids;
      if (!Array.isArray(ids) || ids.length > 100) fail(400, 'INVALID_INPUT', 'Provide up to 100 announcement ids.');
      for (const id of ids) {
        const known = DEMO_ANNOUNCEMENTS.some((item) => item.id === id);
        if (known) workspace.readAnnouncementIds.add(id as number);
      }
      return { ids: [...workspace.readAnnouncementIds] };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/service-notices$/,
    handler: ({ nowMs }) => ({ notices: DEMO_SERVICE_NOTICES.map((notice) => ({ ...notice, serviceDate: serviceDate(nowMs) })) })
  },
  { method: 'GET', pattern: /^\/api\/saved-routes$/, handler: ({ workspace }) => ({ routeIds: [...workspace.savedRouteIds] }) },
  {
    method: 'PUT',
    pattern: /^\/api\/saved-routes\/(\d+)$/,
    handler: ({ params, workspace }) => {
      const routeId = positiveInt(Number(params[0]), 'Route');
      if (!findRoute(routeId)) fail(404, 'NOT_FOUND', 'That route is not part of the demo.');
      if (!workspace.savedRouteIds.includes(routeId)) workspace.savedRouteIds.unshift(routeId);
      return { routeIds: [...workspace.savedRouteIds] };
    }
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/saved-routes\/(\d+)$/,
    handler: ({ params, workspace }) => {
      const routeId = positiveInt(Number(params[0]), 'Route');
      workspace.savedRouteIds = workspace.savedRouteIds.filter((id) => id !== routeId);
      return { routeIds: [...workspace.savedRouteIds] };
    }
  },
  { method: 'GET', pattern: /^\/api\/boarding-preference$/, handler: ({ workspace }) => ({ preference: workspace.boarding }) },
  {
    method: 'PUT',
    pattern: /^\/api\/boarding-preference$/,
    handler: ({ body, workspace }) => {
      const input = bodyObject(body);
      const routeId = positiveInt(input.routeId, 'Route');
      const route = findRoute(routeId);
      if (!route) fail(404, 'NOT_FOUND', 'That route is not part of the demo.');
      let stopId: number | null = null;
      if (input.stopId !== null && input.stopId !== undefined) {
        stopId = positiveInt(input.stopId, 'Stop');
        if (!route.stops.some((stop) => stop.id === stopId)) fail(400, 'INVALID_INPUT', 'That stop is not on this route.');
      }
      workspace.boarding = { routeId, stopId };
      return { preference: workspace.boarding };
    }
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/boarding-preference$/,
    handler: ({ workspace }) => {
      workspace.boarding = null;
      return { preference: null };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/scheduled-trips$/,
    handler: ({ workspace, nowMs }) => ({
      trips: demoBusStates(workspace.startedAt, nowMs)
        .filter((bus) => bus.tripActive && bus.tripId !== null)
        .map((bus) => ({
          id: bus.tripId as number,
          scheduleId: findRoute(bus.routeId ?? -1)?.schedules[0]?.id ?? 0,
          status: 'active',
          busId: bus.busId,
          routeId: bus.routeId as number,
          serviceDate: serviceDate(nowMs)
        }))
    })
  },
  {
    method: 'GET',
    pattern: /^\/api\/notifications$/,
    handler: ({ workspace, nowMs }) => ({
      items: demoBusStates(workspace.startedAt, nowMs)
        .filter((bus) => bus.tripActive && bus.routeId !== null)
        .map((bus) => ({
          key: `trip-${bus.tripId}`,
          title: `${bus.busCode} is running`,
          detail: `${findRoute(bus.routeId ?? -1)?.name ?? 'Demo route'} · simulated trip`,
          href: `/demo/student?route=${bus.routeId}&bus=${bus.busId}#live-panel`
        }))
    })
  },
  { method: 'GET', pattern: /^\/api\/notifications\/preferences$/, handler: ({ workspace }) => ({ preferences: workspace.notificationPreferences }) },
  {
    method: 'PUT',
    pattern: /^\/api\/notifications\/preferences$/,
    handler: ({ body, workspace }) => {
      const input = bodyObject(body);
      const keys: (keyof DemoNotificationPreferences)[] = ['trips', 'service', 'announcements', 'chat'];
      for (const key of keys) {
        if (typeof input[key] !== 'boolean') fail(400, 'INVALID_INPUT', `${key} must be true or false.`);
      }
      workspace.notificationPreferences = {
        trips: input.trips as boolean,
        service: input.service as boolean,
        announcements: input.announcements as boolean,
        chat: input.chat as boolean
      };
      return { preferences: workspace.notificationPreferences };
    }
  },
  { method: 'GET', pattern: /^\/api\/chat$/, handler: (ctx) => ({ rooms: chatRooms(ctx) }) },
  {
    method: 'PUT',
    pattern: /^\/api\/chat\/(\d+)\/membership$/,
    handler: ({ params, nowMs, workspace }) => {
      requireActiveTrip({ workspace, nowMs }, positiveInt(Number(params[0]), 'Trip'));
      return { ok: true };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/chat\/(\d+)\/messages$/,
    handler: ({ params, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      requireActiveTrip({ workspace, nowMs }, tripId);
      const messages = (workspace.messagesByTrip.get(tripId) ?? []).map(toMessage);
      return { messages, nextBefore: null };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/chat\/(\d+)\/messages$/,
    handler: ({ params, body, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      requireActiveTrip({ workspace, nowMs }, tripId);
      const text = bodyObject(body).message;
      if (typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_MESSAGE_LENGTH) {
        fail(400, 'INVALID_INPUT', `Messages must be 1 to ${MAX_MESSAGE_LENGTH} characters.`);
      }
      const message: DemoMessage = {
        id: workspace.nextMessageId++,
        body: text.trim(),
        senderName: 'Demo Student',
        role: 'student',
        createdAt: new Date(nowMs).toISOString(),
        own: true
      };
      const list = workspace.messagesByTrip.get(tripId) ?? [];
      list.push(message);
      workspace.messagesByTrip.set(tripId, list);
      return toMessage(message);
    }
  },
  {
    method: 'PUT',
    pattern: /^\/api\/chat\/(\d+)\/read$/,
    handler: ({ params, body, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      requireActiveTrip({ workspace, nowMs }, tripId);
      const through = positiveInt(bodyObject(body).through, 'Message');
      const previous = workspace.lastReadMessageIdByTrip.get(tripId) ?? 0;
      workspace.lastReadMessageIdByTrip.set(tripId, Math.max(previous, through));
      return { ok: true };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/chat\/(\d+)\/reports$/,
    handler: ({ params, nowMs, workspace }) => {
      requireActiveTrip({ workspace, nowMs }, positiveInt(Number(params[0]), 'Trip'));
      // Reports are recorded nowhere in the demo: no moderator sees them, and nothing is stored.
      return { ok: true };
    }
  }
];

function match(method: Method, path: string): { handler: Handler; params: string[] } | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const found = route.pattern.exec(path);
    if (found) return { handler: route.handler, params: found.slice(1) };
  }
  return null;
}

/** Demo transport for `api()`. Resolves synchronously computed data; rejects for anything outside the demo. */
export const handleDemoRequest: DemoTransport = async (method, rawPath, body) => {
  const path = rawPath.split('?')[0];
  const nowMs = Date.now();
  const workspace = currentWorkspace();
  if (!workspace) fail(401, 'DEMO_ENDED', 'This demo has ended. Start a new demo to continue.');
  if (isDemoExpired(nowMs)) fail(401, 'DEMO_EXPIRED', 'This demo session has ended. Start a new demo to continue.');
  const found = match(method, path);
  if (!found) fail(404, 'DEMO_UNSUPPORTED', 'This part of CampusBus is not available in the demo.');
  return found.handler({ workspace, params: found.params, body, nowMs });
};

/** Snapshot used by the demo's live channel. Returns null once the workspace has ended. */
export function demoFleetSnapshot(routeId?: number): { buses: BusLive[]; serverTime: string } | null {
  const workspace = currentWorkspace();
  const nowMs = Date.now();
  if (!workspace || isDemoExpired(nowMs)) return null;
  return { buses: demoBusStates(workspace.startedAt, nowMs, routeId), serverTime: new Date(nowMs).toISOString() };
}

