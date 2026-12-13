import { haversineMeters, INCIDENT_TYPES } from '@campusbus/shared';
import { DEMO_ROUTES, demoBusName } from './fixtures';
import { demoRoadLegs } from './geography';
import {
  assignedDriverName, recordAudit, type AdminAssignment, type AdminBus, type AdminRoute,
  type DemoAdminState
} from './adminModel';
import { bodyObject, fail, paged, positiveInt, type Route } from './adapterCore';
import { demoBusStates } from './simulator';
import { finishTrip, type DemoIncident, type DemoWorkspace, type TripLogEntry } from './store';

// College Admin endpoints for the public demo. Every read and write uses the visitor's in-memory workspace.
// Anything that would reach a real service is answered with DEMO_UNSUPPORTED (invitations, password resets),
// and route previews use the offline demo road extract, so no request leaves the tab.

const DAY_MS = 86_400_000;
const TELEMETRY_INTERVAL_S = 5;
const TELEMETRY_RETENTION_DAYS = 30;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SYNTHETIC_ROUTE_SPEED_MPS = 7;
const DEMO_LANDMARK_RADIUS_M = 75;

type Admin = DemoAdminState;

// ---------- validation ----------

function invalid(message: string): never {
  fail(400, 'VALIDATION_FAILED', message);
}

function strictKeys(input: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) invalid(`${key} is not a field you can set here.`);
  }
}

function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') invalid(`${label} must be text.`);
  const trimmed = (value as string).trim();
  if (trimmed.length < min || trimmed.length > max) invalid(`${label} must be ${min} to ${max} characters.`);
  return trimmed;
}

function wholeIn(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value as number;
}

function coordinate(value: unknown, limit: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) invalid(`${label} is out of range.`);
  return value as number;
}

function point(lat: unknown, lng: unknown): { lat: number; lng: number } {
  const result = { lat: coordinate(lat, 90, 'Latitude'), lng: coordinate(lng, 180, 'Longitude') };
  if (result.lat === 0 && result.lng === 0) invalid('A stop cannot be at 0,0.');
  return result;
}

interface StopInput {
  id?: number;
  position: number;
  name: string;
  lat: number;
  lng: number;
}

function parseStops(raw: unknown, allowIds: boolean): StopInput[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 200) invalid('A route needs 2 to 200 stops.');
  const stops = (raw as unknown[]).map((item): StopInput => {
    const input = bodyObject(item);
    strictKeys(input, allowIds ? ['id', 'position', 'name', 'lat', 'lng'] : ['position', 'name', 'lat', 'lng']);
    const { lat, lng } = point(input.lat, input.lng);
    return {
      id: input.id === undefined ? undefined : positiveInt(input.id, 'Stop'),
      position: wholeIn(input.position, 'Stop position', 0, 199),
      name: text(input.name, 'Stop name', 1, 120),
      lat,
      lng
    };
  });
  stops.sort((a, b) => a.position - b.position);
  stops.forEach((stop, index) => {
    if (stop.position !== index) invalid('Stop positions must run from 0 without gaps.');
  });
  return stops;
}

// ---------- DTOs ----------

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function routeDto(route: AdminRoute) {
  return {
    id: route.id,
    code: route.code,
    name: route.name,
    status: route.status,
    stops: route.stops.map((stop, position) => ({ ...stop, position })),
    schedules: route.schedules.map((schedule) => ({ ...schedule }))
  };
}

function busDto(admin: Admin, bus: AdminBus) {
  const route = admin.routes.find((candidate) => candidate.id === bus.routeId);
  return {
    id: bus.id,
    code: bus.code,
    capacity: bus.capacity,
    registrationNumber: bus.registrationNumber,
    status: bus.status,
    driverName: assignedDriverName(admin, bus.id),
    routeCode: route?.code ?? null
  };
}

function assignmentDto(admin: Admin, assignment: AdminAssignment) {
  const driver = admin.drivers.find((candidate) => candidate.id === assignment.driverId);
  const bus = admin.buses.find((candidate) => candidate.id === assignment.busId);
  const route = admin.routes.find((candidate) => candidate.id === assignment.routeId);
  return {
    id: assignment.id,
    active: assignment.active,
    createdAt: iso(assignment.createdAtMs),
    endedAt: assignment.endedAtMs === null ? null : iso(assignment.endedAtMs),
    acknowledgedAt: assignment.acknowledgedAt ?? null,
    driverId: assignment.driverId,
    driverName: driver?.name ?? null,
    busId: assignment.busId,
    busCode: bus?.code ?? null,
    routeId: assignment.routeId,
    routeCode: route?.code ?? null
  };
}

function driverUserDto(admin: Admin, driverId: number) {
  const driver = admin.drivers.find((candidate) => candidate.id === driverId);
  return driver
    ? { id: driver.id, email: driver.email, fullName: driver.name, role: 'driver', status: driver.status }
    : null;
}

function tripDto(ws: DemoWorkspace, trip: TripLogEntry, nowMs: number) {
  const bus = ws.admin.buses.find((candidate) => candidate.id === trip.busId);
  const route = ws.admin.routes.find((candidate) => candidate.id === trip.routeId);
  const runtime = ws.runtimes.get(trip.busId);
  const running = trip.status === 'active' && runtime?.tripId === trip.id;
  const live = running ? demoBusStates(ws, nowMs, route?.id).find((candidate) => candidate.tripId === trip.id) : undefined;
  return {
    id: trip.id,
    status: trip.status,
    source: trip.source,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    nextStopIndex: live?.nextStopIndex ?? 0,
    lastSeq: running ? (runtime?.lastSeq ?? 0) : 0,
    busCode: bus?.code ?? null,
    routeCode: route?.code ?? null,
    driverName: ws.admin.drivers.find(driver => driver.id === trip.driverId)?.name ?? null
  };
}

function incidentDto(ws: DemoWorkspace, incident: DemoIncident) {
  const state = ws.admin.incidentStatus.get(incident.id);
  const bus = ws.admin.buses.find((candidate) => candidate.id === incident.busId);
  return {
    id: incident.id,
    type: incident.type,
    status: state?.status ?? 'open',
    note: incident.note,
    createdAt: incident.createdAt,
    resolvedAt: state?.resolvedAtMs ? iso(state.resolvedAtMs) : null,
    busCode: bus?.code ?? null,
    reportedBy: bus ? assignedDriverName(ws.admin, bus.id) : null,
    tripId: null
  };
}

// ---------- state helpers ----------

function activeTripOnBus(ws: DemoWorkspace, busId: number, nowMs: number): boolean {
  return demoBusStates(ws, nowMs).some((bus) => bus.busId === busId && bus.tripActive);
}

function activeTripOnRoute(ws: DemoWorkspace, routeId: number, nowMs: number): boolean {
  return demoBusStates(ws, nowMs, routeId).some((bus) => bus.tripActive);
}

function findBusRecord(admin: Admin, id: number): AdminBus {
  const bus = admin.buses.find((candidate) => candidate.id === id && !candidate.archived);
  if (!bus) fail(404, 'NOT_FOUND', 'Bus not found.');
  return bus;
}

function findRouteRecord(admin: Admin, id: number): AdminRoute {
  const route = admin.routes.find((candidate) => candidate.id === id && !candidate.archived);
  if (!route) fail(404, 'NOT_FOUND', 'Route not found.');
  return route;
}

function findDriverRecord(admin: Admin, id: number) {
  const driver = admin.drivers.find((candidate) => candidate.id === id && !candidate.archived);
  if (!driver) fail(404, 'NOT_FOUND', 'User not found.');
  return driver;
}

function notifyAssignment(ws: DemoWorkspace, assignment: AdminAssignment, nowMs: number): void {
  if (assignment.driverId !== ws.admin.visitorDriverId) return;
  const route = ws.admin.routes.find(item => item.id === assignment.routeId);
  const bus = ws.admin.buses.find(item => item.id === assignment.busId);
  if (!bus || !route) return;
  const notices = ws.driver.notifications;
  for (const notice of notices) {
    if (notice.assignmentId === assignment.id) notice.assignmentActive = assignment.active;
  }
  notices.unshift({
    id: (notices[0]?.id ?? 0) + 1, kind: assignment.active ? 'assigned' : 'revoked',
    busCode: bus.code, routeName: route.name, firstStop: route.stops[0]?.name ?? null,
    lastStop: route.stops.at(-1)?.name ?? null, createdAt: iso(nowMs), readAt: null,
    assignmentId: assignment.id, assignmentActive: assignment.active
  });
}

function endAssignment(ws: DemoWorkspace, assignment: AdminAssignment, nowMs: number): void {
  if (activeTripOnBus(ws, assignment.busId, nowMs)) fail(409, 'TRIP_ACTIVE', 'End the running trip before changing this assignment.');
  assignment.active = false;
  assignment.endedAtMs = nowMs;
  notifyAssignment(ws, assignment, nowMs);
}

function codeTaken(admin: Admin, code: string, exceptRouteId?: number): boolean {
  return admin.routes.some((route) => !route.archived && route.code === code && route.id !== exceptRouteId);
}

// ---------- synthetic campus places and route preview ----------

// Predefined campus locations taken from the synthetic stops. Geocoding searches this list only.
const CAMPUS_PLACES: { label: string; lat: number; lng: number }[] = (() => {
  const seen = new Map<string, { label: string; lat: number; lng: number }>();
  for (const route of DEMO_ROUTES) {
    for (const stop of route.stops) {
      if (!seen.has(stop.name)) seen.set(stop.name, { label: stop.name, lat: stop.lat, lng: stop.lng });
    }
  }
  return [...seen.values()];
})();

function previewRoute(stops: StopInput[]) {
  const legs = demoRoadLegs(stops);
  if (!legs) fail(422, 'DEMO_ROAD_UNAVAILABLE', 'A demo road is available only between supported landmarks.');
  // The simulator loops, but the builder previews the requested journey, not a return to the depot.
  const geometry = legs.slice(0, -1).flatMap((leg, index) => leg.slice(index === 0 ? 0 : 1).map(point => ({ ...point })));
  let distanceM = 0;
  for (let i = 1; i < geometry.length; i++) distanceM += haversineMeters(geometry[i - 1]!, geometry[i]!);
  return {
    geometry,
    distanceM: Math.round(distanceM),
    durationS: Math.round(distanceM / SYNTHETIC_ROUTE_SPEED_MPS)
  };
}

// ---------- reports ----------

function reportsFor(ws: DemoWorkspace, nowMs: number, days: number) {
  const windowStart = nowMs - days * DAY_MS;
  const admin = ws.admin;
  const inWindow = (ms: number) => ms >= windowStart;
  const trips = ws.tripLog.map((trip) => {
    const startedMs = Date.parse(trip.startedAt);
    const endedMs = trip.endedAt ? Date.parse(trip.endedAt) : null;
    return { trip, startedMs, endedMs };
  });
  const completed = trips.filter((item) => item.endedMs !== null);
  const durations = completed.map((item) => ((item.endedMs as number) - item.startedMs) / 60_000);
  const runningBuses = demoBusStates(ws, nowMs).filter((bus) => bus.tripActive);
  const busesWithFix = runningBuses.filter((bus) => bus.position !== null);
  const activeBuses = admin.buses.filter((bus) => !bus.archived && bus.status === 'active');

  const byDay: { day: string; started: number; ended: number }[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const dayStart = nowMs - d * DAY_MS;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(dayStart);
    byDay.push({
      day,
      started: trips.filter((item) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(item.startedMs) === day).length,
      ended: trips.filter((item) => item.endedMs !== null && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(item.endedMs) === day).length
    });
  }

  const samples = trips.reduce((sum, item) => {
    const end = item.endedMs ?? nowMs;
    const overlapStart = Math.max(item.startedMs, nowMs - DAY_MS);
    const overlapS = Math.max(0, (end - overlapStart) / 1000);
    return sum + Math.floor(overlapS / TELEMETRY_INTERVAL_S);
  }, 0);

  const incidents = ws.driver.incidents;
  const incidentStatus = (id: number) => admin.incidentStatus.get(id)?.status ?? 'open';

  return {
    windowDays: days,
    generatedAt: iso(nowMs),
    fleet: {
      totalBuses: admin.buses.filter((bus) => !bus.archived).length,
      activeBuses: activeBuses.length,
      disabledBuses: admin.buses.filter((bus) => !bus.archived && bus.status === 'disabled').length,
      busesWithFixInWindow: busesWithFix.length,
      busesOnTripNow: runningBuses.length,
      gpsAvailabilityPct: activeBuses.length === 0 ? null : Math.round((busesWithFix.length / activeBuses.length) * 100)
    },
    trips: {
      active: trips.filter((item) => item.trip.status === 'active').length,
      ended: completed.length,
      startedInWindow: trips.filter((item) => inWindow(item.startedMs)).length,
      completedInWindow: completed.filter((item) => inWindow(item.endedMs as number)).length,
      averageCompletedMinutes: durations.length === 0 ? null : Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
      byDay
    },
    routes: admin.routes.filter((route) => !route.archived).map((route) => {
      const routeTrips = trips.filter((item) => item.trip.routeId === route.id);
      return {
        routeId: route.id,
        routeCode: route.code,
        routeName: route.name,
        status: route.status,
        tripsInWindow: routeTrips.filter((item) => inWindow(item.startedMs)).length,
        completedTripsInWindow: routeTrips.filter((item) => item.endedMs !== null && inWindow(item.endedMs)).length,
        activeAssignments: admin.assignments.filter((item) => item.active && item.routeId === route.id).length
      };
    }),
    drivers: admin.drivers.filter((driver) => !driver.archived).map((driver) => {
      const driverTrips = trips.filter((item) => item.trip.driverId === driver.id);
      const last = driverTrips.reduce<number | null>((latest, item) => (latest === null || item.startedMs > latest ? item.startedMs : latest), null);
      return {
        driverId: driver.id,
        fullName: driver.name,
        status: driver.status,
        tripsInWindow: driverTrips.filter((item) => inWindow(item.startedMs)).length,
        lastTripStartedAt: last === null ? null : iso(last)
      };
    }),
    incidents: {
      open: incidents.filter((item) => incidentStatus(item.id) === 'open').length,
      resolved: incidents.filter((item) => incidentStatus(item.id) === 'resolved').length,
      inWindow: incidents.filter((item) => inWindow(Date.parse(item.createdAt))).length,
      byType: INCIDENT_TYPES.map((type) => ({ type, count: incidents.filter((item) => item.type === type).length }))
    },
    announcements: {
      published: admin.announcements.filter((item) => !item.archived && item.published).length,
      unpublished: admin.announcements.filter((item) => !item.archived && !item.published).length,
      createdInWindow: admin.announcements.filter((item) => inWindow(item.createdAtMs)).length
    },
    telemetry: { acceptedSamplesLast24h: samples, retentionDays: TELEMETRY_RETENTION_DAYS }
  };
}

// ---------- routes ----------

export const ADMIN_ROUTES: Route[] = [
  // Overview and fleet
  {
    method: 'GET',
    pattern: /^\/api\/admin\/fleet$/,
    handler: ({ workspace, nowMs }) => {
      const buses = demoBusStates(workspace, nowMs);
      const openIncidents = workspace.driver.incidents.filter((item) => (workspace.admin.incidentStatus.get(item.id)?.status ?? 'open') === 'open').length;
      return { buses, openIncidents, activeTrips: buses.filter((bus) => bus.tripActive).length, serverTime: iso(nowMs) };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/stats$/,
    handler: ({ workspace, nowMs }) => {
      const admin = workspace.admin;
      const buses = admin.buses.filter((bus) => !bus.archived);
      const enabled = buses.filter((bus) => bus.status === 'active');
      const drivers = admin.drivers.filter((driver) => !driver.archived);
      const assignedIds = new Set(admin.assignments.filter((item) => item.active).map((item) => item.driverId));
      const openIncidents = workspace.driver.incidents.filter((item) => (admin.incidentStatus.get(item.id)?.status ?? 'open') === 'open').length;
      return {
        buses: buses.length,
        activeBuses: enabled.length,
        fleetSetup: {
          enabledBuses: enabled.length,
          enabledBusesWithoutAssignment: enabled.filter((bus) => !admin.assignments.some((item) => item.active && item.busId === bus.id)).length,
          studentVisibleBuses: enabled.filter((bus) => admin.routes.some((route) => route.id === bus.routeId && route.status === 'active' && !route.archived)).length
        },
        assignedDrivers: drivers.filter((driver) => assignedIds.has(driver.id)).length,
        unassignedDrivers: drivers.filter((driver) => !assignedIds.has(driver.id)).length,
        openIncidents,
        activeTrips: demoBusStates(workspace, nowMs).filter((bus) => bus.tripActive).length,
        routes: admin.routes.filter((route) => !route.archived).length,
        drivers: drivers.length,
        users: drivers.length,
        serverTime: iso(nowMs)
      };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/reports$/,
    handler: ({ workspace, nowMs, query }) => {
      const raw = Number(query.get('days') ?? 30);
      const days = Number.isInteger(raw) && raw >= 1 && raw <= 90 ? raw : 30;
      return reportsFor(workspace, nowMs, days);
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/audit$/,
    handler: ({ workspace, query }) => paged(
      workspace.admin.audit.map((entry) => ({
        id: entry.id,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId,
        meta: null,
        createdAt: iso(entry.createdAtMs),
        actorName: 'Demo administrator'
      })),
      query,
      200
    )
  },

  // Users and drivers
  {
    method: 'GET',
    pattern: /^\/api\/admin\/users$/,
    handler: ({ workspace, query }) => {
      const role = query.get('role');
      const status = query.get('status');
      const q = (query.get('q') ?? '').trim().toLowerCase();
      // The demo roster holds drivers only. Other roles return an empty page rather than invented people.
      if (role && role !== 'driver') return paged([], query, 100);
      const admin = workspace.admin;
      const rows = admin.drivers
        .filter((driver) => !driver.archived)
        .filter((driver) => !status || driver.status === status)
        .filter((driver) => !q || driver.name.toLowerCase().includes(q) || driver.email.includes(q))
        .map((driver) => {
          const assignment = admin.assignments.find((item) => item.active && item.driverId === driver.id);
          const bus = assignment ? admin.buses.find((candidate) => candidate.id === assignment.busId) : undefined;
          const route = bus ? admin.routes.find((candidate) => candidate.id === bus.routeId) : undefined;
          return {
            id: driver.id,
            email: driver.email,
            fullName: driver.name,
            role: 'driver',
            status: driver.status,
            createdAt: iso(admin.assignments[0]?.createdAtMs ?? 0),
            assignedBusId: bus?.id ?? null,
            assignedBusCode: bus?.code ?? null,
            assignedRouteCode: route?.code ?? null
          };
        });
      return paged(rows, query, 100);
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/drivers$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['fullName']);
      const fullName = text(input.fullName, 'Full name', 1, 120);
      const admin = workspace.admin;
      const id = admin.nextDriverId++;
      const email = `driver${id}@demo.example`;
      admin.drivers.push({ id, name: fullName, email, status: 'active', archived: false });
      recordAudit(admin, 'driver.created', 'user', id, nowMs);
      return { user: { id, email, fullName, role: 'driver', status: 'active' } };
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/users\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'User');
      const input = bodyObject(body);
      strictKeys(input, ['status']);
      if (input.status !== 'active' && input.status !== 'disabled') invalid('Status must be active or disabled.');
      const driver = findDriverRecord(workspace.admin, id);
      driver.status = input.status;
      if (input.status === 'disabled') {
        // A disabled driver loses every active assignment and has any running trip ended, as the server does.
        for (const assignment of workspace.admin.assignments) {
          if (!assignment.active || assignment.driverId !== id) continue;
          if (typeof workspace.runtimes.get(assignment.busId)?.tripId === 'number') finishTrip(workspace, assignment.busId, nowMs);
          endAssignment(workspace, assignment, nowMs);
        }
      }
      recordAudit(workspace.admin, input.status === 'disabled' ? 'driver.disabled' : 'driver.enabled', 'user', id, nowMs);
      return { user: driverUserDto(workspace.admin, id) };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/users\/(\d+)\/temporary-password$/,
    handler: () => fail(403, 'DEMO_UNSUPPORTED', 'Password resets are not available in the demo.')
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/student-invitations$/,
    handler: () => fail(403, 'DEMO_UNSUPPORTED', 'Invitations are not sent from the demo.')
  },

  // Buses
  {
    method: 'GET',
    pattern: /^\/api\/admin\/buses$/,
    handler: ({ workspace, query }) => {
      const archived = query.get('archived') === '1';
      const idParam = query.get('id');
      if (idParam !== null && !/^[1-9]\d*$/.test(idParam)) invalid('Bus id must be a positive whole number.');
      const match = query.get('q')?.trim().toLowerCase();
      const status = query.get('status');
      const rows = workspace.admin.buses
        .filter((bus) => bus.archived === archived)
        .filter((bus) => idParam === null || bus.id === Number(idParam))
        .filter((bus) => !status || bus.status === status)
        .map((bus) => busDto(workspace.admin, bus))
        .filter(bus => !match || [bus.code, bus.registrationNumber, bus.driverName, bus.routeCode, demoBusName(bus.id, bus.code)]
          .some(value => value?.toLowerCase().includes(match)));
      return paged(rows, query, 100);
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/buses$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['code', 'capacity', 'registrationNumber']);
      const code = text(input.code, 'Bus code', 1, 30);
      const capacity = wholeIn(input.capacity, 'Capacity', 1, 200);
      const registrationNumber = input.registrationNumber === undefined ? null : text(input.registrationNumber, 'Registration number', 1, 32);
      const admin = workspace.admin;
      if (admin.buses.some((bus) => !bus.archived && bus.code === code)) fail(409, 'CODE_TAKEN', 'A bus with that code already exists.');
      const bus: AdminBus = {
        id: admin.nextBusId++,
        code,
        capacity,
        registrationNumber,
        routeId: null,
        status: 'active',
        archived: false,
        baseSpeedMps: 7
      };
      admin.buses.push(bus);
      recordAudit(admin, 'bus.created', 'bus', bus.id, nowMs);
      return { bus: { id: bus.id, code, capacity, status: bus.status, registrationNumber } };
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/buses\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Bus');
      const input = bodyObject(body);
      strictKeys(input, ['code', 'capacity', 'registrationNumber', 'status']);
      const admin = workspace.admin;
      const bus = admin.buses.find((candidate) => candidate.id === id);
      if (!bus) fail(404, 'NOT_FOUND', 'Bus not found.');
      if (bus.archived) fail(409, 'BUS_ARCHIVED', 'Restore the bus before changing it.');
      if (Object.keys(input).length === 0) invalid('Provide at least one field to change.');
      if (input.code !== undefined) {
        const code = text(input.code, 'Bus code', 1, 30);
        if (admin.buses.some((other) => !other.archived && other.id !== id && other.code === code)) fail(409, 'CODE_TAKEN', 'A bus with that code already exists.');
        bus.code = code;
      }
      if (input.capacity !== undefined) {
        const capacity = wholeIn(input.capacity, 'Capacity', 1, 200);
        const live = demoBusStates(workspace, nowMs).find((candidate) => candidate.busId === id);
        if (live?.tripActive && (live.passengerCount ?? 0) > capacity) fail(409, 'CAPACITY_EXCEEDED', 'More passengers are on board than this capacity allows.');
        bus.capacity = capacity;
      }
      if (input.registrationNumber !== undefined) {
        bus.registrationNumber = input.registrationNumber === null ? null : text(input.registrationNumber, 'Registration number', 1, 32);
      }
      if (input.status !== undefined) {
        if (input.status !== 'active' && input.status !== 'disabled') invalid('Status must be active or disabled.');
        if (input.status === 'disabled' && activeTripOnBus(workspace, id, nowMs)) fail(409, 'TRIP_ACTIVE', 'End the running trip before disabling this bus.');
        bus.status = input.status;
      }
      recordAudit(admin, 'bus.updated', 'bus', id, nowMs);
      return { bus: { id: bus.id, code: bus.code, capacity: bus.capacity, status: bus.status, registrationNumber: bus.registrationNumber } };
    }
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/admin\/buses\/(\d+)$/,
    handler: ({ params, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Bus');
      const admin = workspace.admin;
      const bus = admin.buses.find((candidate) => candidate.id === id);
      if (!bus) fail(404, 'NOT_FOUND', 'Bus not found.');
      if (bus.archived) fail(409, 'ALREADY_ARCHIVED', 'This bus is already archived.');
      if (activeTripOnBus(workspace, id, nowMs)) fail(409, 'TRIP_ACTIVE', 'End the running trip before archiving this bus.');
      if (admin.assignments.some((item) => item.active && item.busId === id)) fail(409, 'BUS_ASSIGNED', 'Unassign the driver before archiving this bus.');
      bus.archived = true;
      recordAudit(admin, 'bus.archived', 'bus', id, nowMs);
      return { bus: { id, archived: true } };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/buses\/(\d+)\/restore$/,
    handler: ({ params, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Bus');
      const bus = workspace.admin.buses.find((candidate) => candidate.id === id);
      if (!bus) fail(404, 'NOT_FOUND', 'Bus not found.');
      if (!bus.archived) fail(409, 'NOT_ARCHIVED', 'This bus is not archived.');
      bus.archived = false;
      recordAudit(workspace.admin, 'bus.restored', 'bus', id, nowMs);
      return { bus: { id, archived: false } };
    }
  },

  // Routes, stops, schedules and route builder
  {
    method: 'GET',
    pattern: /^\/api\/admin\/routes$/,
    handler: ({ workspace, query }) => {
      const page = paged(workspace.admin.routes.filter((route) => !route.archived).map(routeDto), query, 100);
      return { routes: page.items, total: page.total, limit: page.limit, offset: page.offset };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/routes\/(\d+)$/,
    handler: ({ params, workspace }) => ({ route: routeDto(findRouteRecord(workspace.admin, positiveInt(Number(params[0]), 'Route'))) })
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/route-builder\/capabilities$/,
    handler: () => ({ autocomplete: false, geocode: true, reverse: true, routing: true })
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/route-builder\/geocode$/,
    handler: ({ body }) => {
      const input = bodyObject(body);
      strictKeys(input, ['query', 'near']);
      const query = text(input.query, 'Search', 2, 160).toLowerCase();
      const matches = CAMPUS_PLACES.filter((place) => place.label.toLowerCase().includes(query)).slice(0, 5);
      return { matches };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/route-builder\/reverse$/,
    handler: ({ body }) => {
      const input = bodyObject(body);
      strictKeys(input, ['lat', 'lng']);
      const { lat, lng } = point(input.lat, input.lng);
      const nearest = CAMPUS_PLACES.reduce<{ label: string; lat: number; lng: number; d: number } | null>((best, place) => {
        const d = haversineMeters({ lat, lng }, place);
        return best === null || d < best.d ? { ...place, d } : best;
      }, null);
      return { matches: nearest && nearest.d <= DEMO_LANDMARK_RADIUS_M ? [{ label: nearest.label, lat: nearest.lat, lng: nearest.lng }] : [] };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/route-builder\/preview$/,
    handler: ({ body }) => {
      const input = bodyObject(body);
      strictKeys(input, ['stops']);
      return previewRoute(parseStops(input.stops, false));
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/routes$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['code', 'name', 'stops']);
      const admin = workspace.admin;
      const name = text(input.name, 'Route name', 1, 120);
      const code = input.code === undefined ? `R-${admin.nextRouteId.toString(16)}` : text(input.code, 'Route code', 1, 30);
      if (codeTaken(admin, code)) fail(409, 'CODE_TAKEN', 'A route with that code already exists.');
      const stops = input.stops === undefined ? [] : parseStops(input.stops, false);
      if (input.stops !== undefined && stops.length < 2) invalid('A route needs at least two stops.');
      const route: AdminRoute = {
        id: admin.nextRouteId++,
        code,
        name,
        status: 'active',
        archived: false,
        stops: stops.map((stop) => ({ id: admin.nextStopId++, name: stop.name, lat: stop.lat, lng: stop.lng })),
        schedules: []
      };
      admin.routes.push(route);
      recordAudit(admin, 'route.created', 'route', route.id, nowMs);
      return { route: routeDto(route) };
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/routes\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Route');
      const input = bodyObject(body);
      strictKeys(input, ['name', 'status']);
      const route = findRouteRecord(workspace.admin, id);
      if (Object.keys(input).length === 0) invalid('Provide at least one field to change.');
      if (input.name !== undefined) route.name = text(input.name, 'Route name', 1, 120);
      if (input.status !== undefined) {
        if (input.status !== 'active' && input.status !== 'disabled') invalid('Status must be active or disabled.');
        if (input.status === 'disabled' && activeTripOnRoute(workspace, id, nowMs)) fail(409, 'TRIP_ACTIVE', 'End the running trip before disabling this route.');
        route.status = input.status;
      }
      recordAudit(workspace.admin, 'route.updated', 'route', id, nowMs);
      return { route: routeDto(route) };
    }
  },
  {
    method: 'PUT',
    pattern: /^\/api\/admin\/routes\/(\d+)\/stops$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Route');
      const input = bodyObject(body);
      strictKeys(input, ['stops']);
      const route = findRouteRecord(workspace.admin, id);
      if (activeTripOnRoute(workspace, id, nowMs)) fail(409, 'TRIP_ACTIVE', 'Stops cannot change while a trip runs on this route.');
      const stops = parseStops(input.stops, true);
      route.stops = stops.map((stop) => {
        const existing = stop.id === undefined ? undefined : route.stops.find((candidate) => candidate.id === stop.id);
        return { id: existing?.id ?? workspace.admin.nextStopId++, name: stop.name, lat: stop.lat, lng: stop.lng };
      });
      recordAudit(workspace.admin, 'route.stops_updated', 'route', id, nowMs);
      return { route: routeDto(route) };
    }
  },
  {
    method: 'PUT',
    pattern: /^\/api\/admin\/routes\/(\d+)\/schedules$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Route');
      const input = bodyObject(body);
      strictKeys(input, ['schedules']);
      const route = findRouteRecord(workspace.admin, id);
      if (!Array.isArray(input.schedules) || input.schedules.length > 50) invalid('Provide up to 50 departures.');
      const schedules = (input.schedules as unknown[]).map((item) => {
        const row = bodyObject(item);
        strictKeys(row, ['departureTime', 'arrivalTime', 'direction', 'days']);
        if (typeof row.departureTime !== 'string' || !HHMM.test(row.departureTime)) invalid('Departure time must be HH:MM.');
        if (row.arrivalTime !== undefined && row.arrivalTime !== null && (typeof row.arrivalTime !== 'string' || !HHMM.test(row.arrivalTime))) {
          invalid('Arrival time must be HH:MM.');
        }
        if (!Array.isArray(row.days) || row.days.length < 1 || row.days.length > 7) invalid('Choose 1 to 7 days.');
        const days = (row.days as unknown[]).map((day) => wholeIn(day, 'Day', 1, 7));
        return {
          id: workspace.admin.nextScheduleId++,
          departureTime: row.departureTime,
          arrivalTime: (row.arrivalTime as string | null | undefined) ?? null,
          direction: row.direction === undefined || row.direction === null ? null : text(row.direction, 'Direction', 1, 60),
          days
        };
      });
      route.schedules = schedules;
      const kept = new Set(schedules.map((schedule) => schedule.id));
      workspace.admin.serviceNotices = workspace.admin.serviceNotices.filter((notice) => notice.routeId !== id || kept.has(notice.scheduleId));
      recordAudit(workspace.admin, 'route.schedules_updated', 'route', id, nowMs);
      return { route: routeDto(route) };
    }
  },
  {
    method: 'PUT',
    pattern: /^\/api\/admin\/routes\/(\d+)\/service-notice$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Route');
      const input = bodyObject(body);
      strictKeys(input, ['scheduleId', 'date', 'status', 'note']);
      const admin = workspace.admin;
      const route = findRouteRecord(admin, id);
      const scheduleId = positiveInt(input.scheduleId, 'Departure');
      const date = input.date;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) invalid('Choose a valid service date.');
      const departure = new Date(date + 'T00:00:00Z');
      if (!Number.isFinite(departure.valueOf()) || departure.toISOString().slice(0, 10) !== date) invalid('Choose a valid service date.');
      const weekday = departure.getUTCDay() || 7;
      if (!route.schedules.some(schedule => schedule.id === scheduleId && schedule.days.includes(weekday))) {
        fail(404, 'NOT_FOUND', 'No departure on this date was found.');
      }
      if (input.status !== 'delayed' && input.status !== 'cancelled' && input.status !== 'clear') invalid('Status must be delayed, cancelled or clear.');
      const note = input.status !== 'clear' ? text(input.note, 'Note', 1, 300) : '';
      admin.serviceNotices = admin.serviceNotices.filter(notice =>
        notice.routeId !== id || notice.scheduleId !== scheduleId || notice.serviceDate !== date);
      if (input.status !== 'clear') {
        admin.serviceNotices.push({ id: Math.max(0, ...admin.serviceNotices.map((notice) => notice.id)) + 1, routeId: id, scheduleId, serviceDate: date, status: input.status, note });
      }
      recordAudit(admin, 'service_notice.updated', 'route', id, nowMs);
      return undefined;
    }
  },

  // Assignments
  {
    method: 'GET',
    pattern: /^\/api\/admin\/assignment-options$/,
    handler: ({ workspace: { admin } }) => {
      const assigned = admin.assignments.filter(a => a.active);
      return {
        drivers: admin.drivers.filter(d => !d.archived && d.status === 'active').map(d => ({
          id: d.id, fullName: d.name, assignmentId: assigned.find(a => a.driverId === d.id)?.id ?? null
        })),
        buses: admin.buses.filter(b => !b.archived && b.status === 'active').map(b => ({
          id: b.id, code: b.code, assignmentId: assigned.find(a => a.busId === b.id)?.id ?? null
        })),
        routes: admin.routes.filter(r => !r.archived && r.status === 'active').map(({ id, code, name }) => ({ id, code, name }))
      };
    }
  },
  {
    method: 'GET',
    pattern: /^\/api\/admin\/assignments$/,
    handler: ({ workspace, query }) => paged(
      [...workspace.admin.assignments].sort((a, b) => b.createdAtMs - a.createdAtMs).map((item) => assignmentDto(workspace.admin, item)),
      query,
      100
    )
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/assignments$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['driverId', 'busId', 'routeId', 'replacesAssignmentId']);
      const admin = workspace.admin;
      const driverId = positiveInt(input.driverId, 'Driver');
      const busId = positiveInt(input.busId, 'Bus');
      const routeId = positiveInt(input.routeId, 'Route');
      const driver = admin.drivers.find((candidate) => candidate.id === driverId && !candidate.archived);
      if (!driver) fail(404, 'NOT_FOUND', 'Driver not found.');
      if (driver.status !== 'active') fail(409, 'DRIVER_DISABLED', 'This driver account is disabled.');
      const bus = findBusRecord(admin, busId);
      if (bus.status !== 'active') fail(409, 'BUS_DISABLED', 'This bus is disabled.');
      const route = findRouteRecord(admin, routeId);
      if (route.status !== 'active') fail(409, 'ROUTE_DISABLED', 'This route is disabled.');
      let replaced: AdminAssignment | undefined;
      if (input.replacesAssignmentId !== undefined) {
        const replacementId = positiveInt(input.replacesAssignmentId, 'Assignment');
        replaced = admin.assignments.find((item) => item.id === replacementId && item.active);
        if (!replaced) fail(404, 'NOT_FOUND', 'The assignment to replace is not active.');
        if (activeTripOnBus(workspace, replaced.busId, nowMs)) {
          fail(409, 'TRIP_ACTIVE', 'End the running trip before changing this assignment.');
        }
      }
      if (admin.assignments.some((item) => item !== replaced && item.active && item.driverId === driverId)) fail(409, 'DRIVER_ASSIGNED', 'This driver already has an active assignment.');
      if (admin.assignments.some((item) => item !== replaced && item.active && item.busId === busId)) fail(409, 'BUS_ASSIGNED', 'This bus already has an active assignment.');
      if (bus.routeId !== routeId && activeTripOnBus(workspace, busId, nowMs)) fail(409, 'TRIP_ACTIVE', 'This bus is running a trip on another route.');
      if (replaced) endAssignment(workspace, replaced, nowMs);
      bus.routeId = routeId;
      const assignment: AdminAssignment = { id: admin.nextAssignmentId++, driverId, busId, routeId, active: true, createdAtMs: nowMs, endedAtMs: null };
      admin.assignments.push(assignment);
      notifyAssignment(workspace, assignment, nowMs);
      recordAudit(admin, 'assignment.created', 'assignment', assignment.id, nowMs);
      if (replaced) recordAudit(admin, 'assignment.ended', 'assignment', replaced.id, nowMs);
      return { assignmentId: assignment.id };
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/assignments\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Assignment');
      const input = bodyObject(body);
      strictKeys(input, ['active']);
      if (input.active !== false) invalid('Only ending an assignment is supported.');
      const assignment = workspace.admin.assignments.find((item) => item.id === id);
      if (!assignment) fail(404, 'NOT_FOUND', 'Assignment not found.');
      if (!assignment.active) return { ok: true };
      // Explicit revocation mirrors production: end the running synthetic trip, then release the assignment.
      finishTrip(workspace, assignment.busId, nowMs);
      endAssignment(workspace, assignment, nowMs);
      recordAudit(workspace.admin, 'assignment.ended', 'assignment', id, nowMs);
      return { ok: true };
    }
  },

  // Trips
  {
    method: 'GET',
    pattern: /^\/api\/admin\/trips$/,
    handler: ({ workspace, nowMs, query }) => {
      const status = query.get('status') === 'ended' ? 'ended' : 'active';
      const rows = workspace.tripLog.filter((trip) => trip.status === status).map((trip) => tripDto(workspace, trip, nowMs));
      return paged(rows, query, 100);
    }
  },

  // Incidents
  {
    method: 'GET',
    pattern: /^\/api\/admin\/incidents$/,
    handler: ({ workspace, query }) => {
      const wantResolved = query.get('status') === 'resolved';
      const rows = workspace.driver.incidents
        .map((incident) => incidentDto(workspace, incident))
        .filter((incident) => (incident.status === 'resolved') === wantResolved)
        .reverse();
      return paged(rows, query, 100);
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/incidents\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Incident');
      const input = bodyObject(body);
      strictKeys(input, ['status']);
      if (input.status !== 'resolved') invalid('Incidents can only be marked resolved.');
      if (!workspace.driver.incidents.some((incident) => incident.id === id)) fail(404, 'NOT_FOUND', 'Incident not found.');
      workspace.admin.incidentStatus.set(id, { status: 'resolved', resolvedAtMs: nowMs });
      recordAudit(workspace.admin, 'incident.resolved', 'incident', id, nowMs);
      return { incident: { id, status: 'resolved', resolvedAt: iso(nowMs) } };
    }
  },

  // Announcements
  {
    method: 'GET',
    pattern: /^\/api\/admin\/announcements$/,
    handler: ({ workspace, query }) => {
      const archived = query.get('archived') === '1';
      const rows = workspace.admin.announcements
        .filter((item) => item.archived === archived)
        .map((item) => ({
          id: item.id,
          title: item.title,
          body: item.body,
          severity: item.severity,
          published: item.published,
          expiresAt: item.expiresAtMs === null ? null : iso(item.expiresAtMs),
          createdAt: iso(item.createdAtMs),
          platformIssued: false
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return paged(rows, query, 100);
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/announcements$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['title', 'body', 'severity', 'expiresAt']);
      const title = text(input.title, 'Title', 1, 120);
      const messageBody = text(input.body, 'Message', 1, 2000);
      let severity: 'info' | 'alert' = 'info';
      if (input.severity === 'alert') severity = 'alert';
      else if (input.severity !== undefined && input.severity !== 'info') invalid('Severity must be info or alert.');
      let expiresAtMs: number | null = null;
      if (input.expiresAt !== undefined && input.expiresAt !== null) {
        expiresAtMs = typeof input.expiresAt === 'string' ? Date.parse(input.expiresAt) : NaN;
        if (Number.isNaN(expiresAtMs)) invalid('Expiry must be a valid date and time.');
      }
      const admin = workspace.admin;
      const announcement = {
        id: admin.nextAnnouncementId++,
        title,
        body: messageBody,
        severity,
        published: true,
        expiresAtMs,
        createdAtMs: nowMs,
        archived: false
      };
      admin.announcements.push(announcement);
      recordAudit(admin, 'announcement.created', 'announcement', announcement.id, nowMs);
      return {
        announcement: {
          id: announcement.id,
          title,
          body: messageBody,
          severity,
          published: true,
          expiresAt: expiresAtMs === null ? null : iso(expiresAtMs)
        }
      };
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/announcements\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Announcement');
      const input = bodyObject(body);
      strictKeys(input, ['published']);
      if (typeof input.published !== 'boolean') invalid('Published must be true or false.');
      const item = workspace.admin.announcements.find((candidate) => candidate.id === id);
      if (!item) fail(404, 'NOT_FOUND', 'Announcement not found.');
      if (item.archived) fail(409, 'ARCHIVED', 'Restore the announcement before changing it.');
      item.published = input.published;
      recordAudit(workspace.admin, 'announcement.updated', 'announcement', id, nowMs);
      return { announcement: { id, published: item.published } };
    }
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/admin\/announcements\/(\d+)$/,
    handler: ({ params, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Announcement');
      const item = workspace.admin.announcements.find((candidate) => candidate.id === id);
      if (!item) fail(404, 'NOT_FOUND', 'Announcement not found.');
      if (item.archived) fail(409, 'ALREADY_ARCHIVED', 'This announcement is already archived.');
      item.archived = true;
      recordAudit(workspace.admin, 'announcement.archived', 'announcement', id, nowMs);
      return { announcement: { id, archived: true } };
    }
  },
  {
    method: 'POST',
    pattern: /^\/api\/admin\/announcements\/(\d+)\/restore$/,
    handler: ({ params, workspace, nowMs }) => {
      const id = positiveInt(Number(params[0]), 'Announcement');
      const item = workspace.admin.announcements.find((candidate) => candidate.id === id);
      if (!item) fail(404, 'NOT_FOUND', 'Announcement not found.');
      if (!item.archived) fail(409, 'NOT_ARCHIVED', 'This announcement is not archived.');
      item.archived = false;
      recordAudit(workspace.admin, 'announcement.restored', 'announcement', id, nowMs);
      return { announcement: { id, archived: false } };
    }
  },

  // Chat moderation and campus settings
  {
    method: 'GET',
    pattern: /^\/api\/admin\/chat-reports$/,
    handler: ({ workspace }) => ({
      reports: workspace.admin.chatReports.slice(0, 100).map((report) => ({
        messageId: report.messageId,
        body: report.body,
        reason: report.reason,
        createdAt: iso(report.createdAtMs),
        reporterId: report.reporterId
      }))
    })
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/chat-reports\/(\d+)$/,
    handler: ({ params, body, workspace, nowMs }) => {
      const messageId = positiveInt(Number(params[0]), 'Message');
      const input = bodyObject(body);
      strictKeys(input, ['hide']);
      if (typeof input.hide !== 'boolean') invalid('Hide must be true or false.');
      const admin = workspace.admin;
      if (!admin.chatReports.some((report) => report.messageId === messageId)) fail(404, 'NOT_FOUND', 'Open report not found.');
      admin.chatReports = admin.chatReports.filter((report) => report.messageId !== messageId);
      if (input.hide) {
        for (const list of workspace.messagesByTrip.values()) {
          const index = list.findIndex((message) => message.id === messageId);
          if (index !== -1) list.splice(index, 1);
        }
      }
      recordAudit(admin, input.hide ? 'chat_message.hidden' : 'chat_report.dismissed', 'message', messageId, nowMs);
      return undefined;
    }
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/admin\/campus$/,
    handler: ({ body, workspace, nowMs }) => {
      const input = bodyObject(body);
      strictKeys(input, ['name', 'transportEmail', 'chatRetentionDays']);
      if (Object.keys(input).length === 0) invalid('Provide at least one field to change.');
      const campus = workspace.admin.campus;
      if (input.name !== undefined) campus.name = text(input.name, 'Name', 1, 120);
      if (input.transportEmail !== undefined) {
        if (input.transportEmail === null) campus.transportEmail = null;
        else {
          const email = text(input.transportEmail, 'Transport email', 3, 254).toLowerCase();
          if (!EMAIL.test(email)) invalid('Enter a valid transport email address.');
          campus.transportEmail = email;
        }
      }
      if (input.chatRetentionDays !== undefined) campus.chatRetentionDays = wholeIn(input.chatRetentionDays, 'Chat retention', 1, 90);
      recordAudit(workspace.admin, 'campus.updated', 'campus', null, nowMs);
      return { campus: { name: campus.name, transportEmail: campus.transportEmail, chatRetentionDays: campus.chatRetentionDays } };
    }
  }
];

