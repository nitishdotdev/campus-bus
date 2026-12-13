import { DEFAULT_THRESHOLDS, INCIDENT_TYPES, type BusLive } from '@campusbus/shared';
import type { DemoTransport } from '../lib/api';
import { type Context, type Route, bodyObject, fail, positiveInt } from './adapterCore';
import { visitorAssignmentId, visitorBusId, type AdminBus, type AdminRoute } from './adminModel';
import { ADMIN_ROUTES, routeDto } from './adminRoutes';
import { demoBusStates, demoFixForTrip } from './simulator';
import {
  beginTrip, currentWorkspace, finishTrip, isDemoExpired,
  type DemoMessage, type DemoNotificationPreferences, type DemoWorkspace
} from './store';

// Demo transport: answers the dashboards' API calls from the visitor's in-memory workspace.
// It never sends a request to the network. Unknown paths fail closed with DEMO_UNSUPPORTED, so an
// endpoint that is not implemented here cannot reach a real service by accident.

const MAX_MESSAGE_LENGTH = 500;
const TELEMETRY_INTERVAL_MS = 5000;
const TRIP_PAGE_MAX = 50;

// Lookups read the visitor's Admin records, so an Admin edit (rename, archive, stop change) is seen by every role.
function findRoute(workspace: DemoWorkspace, routeId: number | null): AdminRoute | undefined {
  if (routeId === null) return undefined;
  return workspace.admin.routes.find((route) => route.id === routeId && !route.archived);
}

function findBus(workspace: DemoWorkspace, busId: number): AdminBus | undefined {
  return workspace.admin.buses.find((bus) => bus.id === busId && !bus.archived);
}

function serviceDate(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(nowMs);
}

function unreadCount(workspace: DemoWorkspace, tripId: number): number {
  const list = workspace.messagesByTrip.get(tripId) ?? [];
  const lastRead = workspace.lastReadMessageIdByTrip.get(tripId) ?? 0;
  return list.filter((message) => message.id > lastRead && !message.own).length;
}

function activeTripBuses(ctx: Pick<Context, 'workspace' | 'nowMs'>): BusLive[] {
  return demoBusStates(ctx.workspace, ctx.nowMs).filter((bus) => bus.tripActive && bus.tripId !== null);
}

function requireActiveTrip(ctx: Pick<Context, 'workspace' | 'nowMs'>, tripId: number): BusLive {
  const trip = activeTripBuses(ctx).find((bus) => bus.tripId === tripId);
  if (!trip) fail(404, 'NOT_FOUND', 'That trip is not running in the demo.');
  return trip;
}

/** The bus the visitor's driver account is assigned to now. Admin assignment changes move it. */
function driverBusId(workspace: DemoWorkspace): number {
  const busId = visitorBusId(workspace.admin);
  if (busId === null) fail(404, 'NOT_FOUND', 'No bus is assigned to you.');
  return busId;
}

/** The driver may act only on the trip of the bus assigned to them. Other trips are not theirs. */
function requireDriverTrip(ctx: Pick<Context, 'workspace' | 'nowMs'>, tripId: number): BusLive {
  const busId = visitorBusId(ctx.workspace.admin);
  const bus = busId === null ? undefined : demoBusStates(ctx.workspace, ctx.nowMs).find((candidate) => candidate.busId === busId);
  if (!bus || bus.tripId !== tripId) fail(404, 'NOT_FOUND', 'That trip is not one of your trips.');
  return bus;
}

function assignmentPayload(ctx: Pick<Context, 'workspace' | 'nowMs'>) {
  const { workspace, nowMs } = ctx;
  const busId = visitorBusId(workspace.admin);
  const assignmentId = visitorAssignmentId(workspace.admin);
  const bus = busId === null ? undefined : findBus(workspace, busId);
  const route = bus ? findRoute(workspace, bus.routeId) : undefined;
  const live = busId === null ? undefined : demoBusStates(workspace, nowMs).find((candidate) => candidate.busId === busId);
  const runtime = busId === null ? undefined : workspace.runtimes.get(busId);
  const activeTrip = live?.tripId && runtime
    ? {
        id: live.tripId,
        source: 'simulated' as const,
        lastSeq: runtime.lastSeq,
        nextStopIndex: live.nextStopIndex,
        startedAt: new Date(runtime.startedAt).toISOString()
      }
    : null;
  return {
    assignment: bus && route && assignmentId !== null
      ? {
          id: assignmentId,
          acknowledgedAt: workspace.admin.assignments.find(item => item.id === assignmentId)?.acknowledgedAt ?? null,
          busId: bus.id,
          busCode: bus.code,
          routeId: route.id,
          routeCode: route.code,
          routeName: route.name
        }
      : null,
    bus: bus ? { capacity: bus.capacity, status: bus.status } : null,
    route: route ? routeDto(route) : null,
    activeTrip,
    telemetryIntervalMs: TELEMETRY_INTERVAL_MS
  };
}

function isLatitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
}

function isLongitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
}

function chatRooms(ctx: Pick<Context, 'workspace' | 'nowMs'>) {
  return activeTripBuses(ctx).map((bus) => ({
    tripId: bus.tripId as number,
    busCode: bus.busCode,
    routeName: findRoute(ctx.workspace, bus.routeId)?.name ?? 'Demo route',
    driverName: bus.driverName ?? 'Driver',
    status: 'active' as const,
    live: true,
    unread: unreadCount(ctx.workspace, bus.tripId as number)
  }));
}

const ROUTES: Route[] = [
  ...ADMIN_ROUTES,
  {
    method: 'GET',
    pattern: /^\/api\/config$/,
    handler: () => ({ thresholds: DEFAULT_THRESHOLDS, simulatedGpsAllowed: true })
  },
  {
    method: 'GET',
    pattern: /^\/api\/campus$/,
    handler: ({ workspace }) => ({ campus: { name: workspace.admin.campus.name, transportEmail: workspace.admin.campus.transportEmail } })
  },
  {
    method: 'GET',
    pattern: /^\/api\/routes$/,
    handler: ({ workspace }) => ({ routes: workspace.admin.routes.filter((route) => !route.archived).map(routeDto) })
  },
  {
    method: 'GET',
    pattern: /^\/api\/buses$/,
    handler: ({ workspace, nowMs }) => ({ buses: demoBusStates(workspace, nowMs), serverTime: new Date(nowMs).toISOString() })
  },
  {
    method: 'GET',
    pattern: /^\/api\/routes\/(\d+)\/live$/,
    handler: ({ params, workspace, nowMs }) => {
      const routeId = positiveInt(Number(params[0]), 'Route');
      if (!findRoute(workspace, routeId)) fail(404, 'NOT_FOUND', 'That route is not part of the demo.');
      return { buses: demoBusStates(workspace, nowMs, routeId), serverTime: new Date(nowMs).toISOString() };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/announcements$/,
    handler: ({ workspace, nowMs }) => ({
      items: workspace.admin.announcements
        .filter((item) => !item.archived && item.published && (item.expiresAtMs === null || item.expiresAtMs > nowMs))
        .map((item) => ({
          id: item.id,
          title: item.title,
          body: item.body,
          severity: item.severity,
          createdAt: new Date(item.createdAtMs).toISOString()
        }))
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
        if (workspace.admin.announcements.some((item) => item.id === id && !item.archived)) workspace.readAnnouncementIds.add(id as number);
      }
      return { ids: [...workspace.readAnnouncementIds] };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/service-notices$/,
    handler: ({ workspace, nowMs }) => ({
      notices: workspace.admin.serviceNotices.map((notice) => ({
        ...notice,
        routeName: findRoute(workspace, notice.routeId)?.name ?? '',
        serviceDate: serviceDate(nowMs)
      }))
    })
  },
  { method: 'GET', pattern: /^\/api\/saved-routes$/, handler: ({ workspace }) => ({ routeIds: [...workspace.savedRouteIds] }) },
  {
    method: 'PUT',
    pattern: /^\/api\/saved-routes\/(\d+)$/,
    handler: ({ params, workspace }) => {
      const routeId = positiveInt(Number(params[0]), 'Route');
      if (!findRoute(workspace, routeId)) fail(404, 'NOT_FOUND', 'That route is not part of the demo.');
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
      const route = findRoute(workspace, routeId);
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
    handler: (ctx) => ({
      trips: activeTripBuses(ctx).map((bus) => ({
        id: bus.tripId as number,
        scheduleId: findRoute(ctx.workspace, bus.routeId)?.schedules[0]?.id ?? 0,
        status: 'active',
        busId: bus.busId,
        routeId: bus.routeId as number,
        serviceDate: serviceDate(ctx.nowMs)
      }))
    })
  },
  {
    method: 'GET',
    pattern: /^\/api\/notifications$/,
    handler: (ctx) => ({
      items: activeTripBuses(ctx).map((bus) => ({
        key: `trip-${bus.tripId}`,
        title: `${bus.busCode} is running`,
        detail: `${findRoute(ctx.workspace, bus.routeId)?.name ?? 'Demo route'} · simulated trip`,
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
    handler: (ctx) => {
      requireActiveTrip(ctx, positiveInt(Number(ctx.params[0]), 'Trip'));
      return { ok: true };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/chat\/(\d+)\/messages$/,
    handler: ({ params, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      requireActiveTrip({ workspace, nowMs }, tripId);
      const messages = (workspace.messagesByTrip.get(tripId) ?? []).map((message) => ({ ...message }));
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
      return { ...message };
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
    handler: ({ params, body, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      requireActiveTrip({ workspace, nowMs }, tripId);
      const input = bodyObject(body);
      const messageId = positiveInt(input.messageId, 'Message');
      const message = (workspace.messagesByTrip.get(tripId) ?? []).find((item) => item.id === messageId);
      if (!message) fail(404, 'NOT_FOUND', 'That message is not in this chat.');
      const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 200) : 'Reported';
      // Queued for the demo's moderation view only. Nothing is sent anywhere.
      if (!workspace.admin.chatReports.some((report) => report.messageId === messageId)) {
        workspace.admin.chatReports.push({ messageId, body: message.body, reason, createdAtMs: nowMs, reporterId: 0 });
      }
      return { ok: true };
    }
  },

  // Driver dashboard. The visitor is assigned one bus and may act only on that bus's trips.
  { method: 'GET', pattern: /^\/api\/driver\/assignment$/, handler: (ctx) => assignmentPayload(ctx) },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/assignments\/(\d+)\/acknowledge$/,
    handler: ({ params, nowMs, workspace }) => {
      const assignmentId = visitorAssignmentId(workspace.admin);
      if (assignmentId === null || positiveInt(Number(params[0]), 'Assignment') !== assignmentId) fail(404, 'NOT_FOUND', 'That assignment is not yours.');
      const assignment = workspace.admin.assignments.find(item => item.id === assignmentId)!;
      assignment.acknowledgedAt ??= new Date(nowMs).toISOString();
      return { acknowledgedAt: assignment.acknowledgedAt };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/trips$/,
    handler: ({ body, nowMs, workspace }) => {
      const input = bodyObject(body);
      if (input.source !== undefined && input.source !== 'production' && input.source !== 'simulated') {
        fail(400, 'INVALID_INPUT', 'Trip source must be production or simulated.');
      }
      if (input.scheduleId !== undefined && input.scheduleId !== null) positiveInt(input.scheduleId, 'Schedule');
      const busId = driverBusId(workspace);
      const bus = demoBusStates(workspace, nowMs).find((candidate) => candidate.busId === busId);
      if (!bus || bus.busStatus !== 'active' || bus.routeId === null) fail(409, 'BUS_DISABLED', 'Your bus is not available for trips.');
      const route = findRoute(workspace, bus.routeId);
      if (route?.status !== 'active') fail(409, 'ROUTE_DISABLED', 'Your route is disabled.');
      if (route.stops.length < 2) fail(409, 'ROUTE_INCOMPLETE', 'Add at least two stops before starting a trip.');
      if (bus.tripId) fail(409, 'TRIP_ACTIVE', 'A trip is already running for your bus.');
      // Demo trips always use simulated GPS: the visitor's device location is never read in the demo.
      const tripId = beginTrip(workspace, busId, nowMs);
      return {
        trip: {
          id: tripId,
          source: 'simulated',
          lastSeq: 0,
          nextStopIndex: demoBusStates(workspace, nowMs, route.id).find(item => item.tripId === tripId)!.nextStopIndex,
          startedAt: new Date(nowMs).toISOString()
        }
      };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/trips\/(\d+)\/end$/,
    handler: ({ params, nowMs, workspace }) => {
      requireDriverTrip({ workspace, nowMs }, positiveInt(Number(params[0]), 'Trip'));
      finishTrip(workspace, driverBusId(workspace), nowMs);
      return { ok: true };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/trips\/(\d+)\/telemetry$/,
    handler: ({ params, body, nowMs, workspace }) => {
      requireDriverTrip({ workspace, nowMs }, positiveInt(Number(params[0]), 'Trip'));
      const input = bodyObject(body);
      const seq = positiveInt(input.seq, 'Sequence');
      if (!isLatitude(input.lat) || !isLongitude(input.lng)) fail(400, 'INVALID_INPUT', 'Coordinates are not valid.');
      if (input.source !== 'simulated') fail(422, 'SOURCE_MISMATCH', 'This trip uses simulated GPS.');
      const runtime = workspace.runtimes.get(driverBusId(workspace));
      if (!runtime) fail(404, 'NOT_FOUND', 'That trip is not running in the demo.');
      const serverTime = new Date(nowMs).toISOString();
      // Repeats change nothing and out-of-order samples are refused. The bus position comes from the demo
      // simulator, so a posted coordinate never moves a bus.
      if (seq === runtime.lastSeq) return { accepted: false, reason: 'DUPLICATE', serverTime };
      if (seq < runtime.lastSeq) return { accepted: false, reason: 'OUT_OF_ORDER', serverTime };
      runtime.lastSeq = seq;
      return { accepted: true, acceptedAt: serverTime, serverTime };
    }
  },
  {
    method: 'PUT',
    pattern: /^\/api\/driver\/trips\/(\d+)\/occupancy$/,
    handler: ({ params, body, nowMs, workspace }) => {
      const tripId = positiveInt(Number(params[0]), 'Trip');
      const bus = requireDriverTrip({ workspace, nowMs }, tripId);
      const passengers = bodyObject(body).passengers;
      if (typeof passengers !== 'number' || !Number.isInteger(passengers) || passengers < 0 || passengers > (bus.capacity ?? 0)) {
        fail(400, 'INVALID_INPUT', 'Passenger count must be between 0 and the bus capacity.');
      }
      workspace.driver.occupancyByTrip.set(tripId, passengers);
      return { ok: true, passengers };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/incidents$/,
    handler: ({ body, nowMs, workspace }) => {
      const input = bodyObject(body);
      if (typeof input.type !== 'string' || !(INCIDENT_TYPES as readonly string[]).includes(input.type)) {
        fail(400, 'INVALID_INPUT', 'Choose a valid incident type.');
      }
      if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500)) {
        fail(400, 'INVALID_INPUT', 'Notes must be 500 characters or fewer.');
      }
      const incident = {
        id: workspace.driver.nextIncidentId++,
        busId: driverBusId(workspace),
        type: input.type,
        note: typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null,
        createdAt: new Date(nowMs).toISOString()
      };
      workspace.driver.incidents.unshift(incident);
      return { incident };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/driver\/notifications$/,
    handler: ({ workspace }) => {
      const items = [...workspace.driver.notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { items, unreadCount: items.filter((item) => item.readAt === null).length };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/notifications\/(\d+)\/read$/,
    handler: ({ params, nowMs, workspace }) => {
      const id = positiveInt(Number(params[0]), 'Notification');
      const item = workspace.driver.notifications.find((candidate) => candidate.id === id);
      if (!item) fail(404, 'NOT_FOUND', 'That notification is not yours.');
      item.readAt ??= new Date(nowMs).toISOString();
      return { ok: true };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/driver\/notifications\/read-all$/,
    handler: ({ nowMs, workspace }) => {
      for (const item of workspace.driver.notifications) item.readAt ??= new Date(nowMs).toISOString();
      return { ok: true };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/driver\/trips$/,
    handler: ({ query, workspace, nowMs }) => {
      const status = query.get('status') ?? 'all';
      if (!['all', 'active', 'ended'].includes(status)) fail(400, 'INVALID_INPUT', 'Status must be all, active or ended.');
      const limit = Math.min(TRIP_PAGE_MAX, Math.max(1, Number(query.get('limit') ?? 20) || 20));
      const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
      const driverBus = visitorBusId(workspace.admin);
      const live = demoBusStates(workspace, nowMs).find((bus) => bus.busId === driverBus);
      const all = workspace.tripLog
        .filter((trip) => trip.driverId === workspace.admin.visitorDriverId && (status === 'all' || trip.status === status))
        .map((trip) => {
          const bus = findBus(workspace, trip.busId);
          const route = workspace.admin.routes.find(item => item.id === trip.routeId);
          return {
            id: trip.id,
            status: trip.status,
            source: trip.source,
            startedAt: trip.startedAt,
            endedAt: trip.endedAt,
            busCode: bus?.code ?? '',
            routeCode: route?.code ?? '',
            routeName: route?.name ?? '',
            nextStopIndex: trip.status === 'active' && live?.tripId === trip.id ? live.nextStopIndex : 0
          };
        });
      return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
    }
  }
];

function match(method: Route['method'], path: string): { handler: Route['handler']; params: string[] } | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const found = route.pattern.exec(path);
    if (found) return { handler: route.handler, params: found.slice(1) };
  }
  return null;
}

/** Demo transport for `api()`. Resolves synchronously computed data; rejects for anything outside the demo. */
export const handleDemoRequest: DemoTransport = async (method, rawPath, body) => {
  const [path = '', search = ''] = rawPath.split('?');
  const nowMs = Date.now();
  if (isDemoExpired(nowMs)) fail(401, 'DEMO_EXPIRED', 'This demo session has ended. Start a new demo to continue.');
  const workspace = currentWorkspace();
  if (!workspace) fail(401, 'DEMO_ENDED', 'This demo has ended. Start a new demo to continue.');
  const found = match(method, path);
  if (!found) fail(404, 'DEMO_UNSUPPORTED', 'This part of CampusBus is not available in the demo.');
  return found.handler({ workspace, nowMs, params: found.params, body, query: new URLSearchParams(search) });
};

/** Snapshot used by the demo's live channel. Returns null once the workspace has ended. */
export function demoFleetSnapshot(routeId?: number): { buses: BusLive[]; serverTime: string } | null {
  const workspace = currentWorkspace();
  const nowMs = Date.now();
  if (!workspace || isDemoExpired(nowMs)) return null;
  return { buses: demoBusStates(workspace, nowMs, routeId), serverTime: new Date(nowMs).toISOString() };
}

/** Simulated fix for a running demo trip. The driver's sender reads it in place of device geolocation. */
export function demoFixFor(tripId: number): { lat: number; lng: number; speedMps: number } | null {
  const workspace = currentWorkspace();
  if (!workspace || isDemoExpired()) return null;
  return demoFixForTrip(workspace, tripId, Date.now());
}
