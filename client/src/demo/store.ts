import { DEMO_BUSES, DEMO_CHAT_SEED, DEMO_ROUTES, demoTripId } from './fixtures';
import { seedAdminState, type DemoAdminState } from './adminModel';

// Per-visitor demo workspace. It lives in memory in this tab only: nothing is written to storage,
// nothing is sent to the server, and it disappears when the visitor exits, resets or the session expires.

/** A demo session ends this long after it starts. Checked on every request, not only in the interface. */
export const DEMO_SESSION_MS = 30 * 60 * 1000;

/**
 * Each trip start or end moves a bus to a new version band, so a state from an earlier trip can never
 * overwrite a later one. Within a band the version rises by one per simulated second.
 */
export const VERSION_STRIDE = 1_000_000;

/** The bus assigned to the visitor when they open the driver demo. */
export const DEMO_DRIVER_BUS_ID = 5;

export interface DemoMessage {
  id: number;
  body: string;
  senderName: string;
  role: string;
  createdAt: string;
  own: boolean;
}

export interface DemoNotificationPreferences {
  trips: boolean;
  service: boolean;
  announcements: boolean;
  chat: boolean;
}

/** Live state of one bus in the demo fleet. A bus with no trip has `tripId: null` and no position. */
export interface BusRuntime {
  tripId: number | null;
  startedAt: number;
  versionBase: number;
  lastSeq: number;
}

export interface TripLogEntry {
  id: number;
  driverId: number;
  routeId: number;
  busId: number;
  status: 'active' | 'ended';
  source: 'simulated';
  startedAt: string;
  endedAt: string | null;
}

export interface DemoIncident {
  id: number;
  busId: number;
  type: string;
  note: string | null;
  createdAt: string;
}

export interface DemoAssignmentNotification {
  id: number;
  kind: 'assigned' | 'revoked';
  busCode: string;
  routeName: string;
  firstStop: string | null;
  lastStop: string | null;
  createdAt: string;
  readAt: string | null;
  assignmentId: number;
  assignmentActive: boolean;
}

export interface DemoDriverState {
  incidents: DemoIncident[];
  nextIncidentId: number;
  notifications: DemoAssignmentNotification[];
  occupancyByTrip: Map<number, number>;
}

export interface DemoWorkspace {
  startedAt: number;
  /** Increases on every trip start or end. Feeds BusRuntime.versionBase. */
  transitions: number;
  nextTripId: number;
  runtimes: Map<number, BusRuntime>;
  tripLog: TripLogEntry[];
  savedRouteIds: number[];
  trackedBus: { busId: number; routeId: number } | null;
  boarding: { routeId: number; stopId: number | null } | null;
  readAnnouncementIds: Set<number>;
  notificationPreferences: DemoNotificationPreferences;
  messagesByTrip: Map<number, DemoMessage[]>;
  lastReadMessageIdByTrip: Map<number, number>;
  nextMessageId: number;
  driver: DemoDriverState;
  /** Mutable College Admin records: fleet, routes, drivers, assignments, announcements and audit history. */
  admin: DemoAdminState;
}

function seededWorkspace(startedAt: number): DemoWorkspace {
  const messagesByTrip = new Map<number, DemoMessage[]>();
  let nextMessageId = 1;
  for (const seed of DEMO_CHAT_SEED) {
    const list = messagesByTrip.get(seed.tripId) ?? [];
    list.push({
      id: nextMessageId++,
      body: seed.body,
      senderName: seed.senderName,
      role: seed.role,
      createdAt: new Date(startedAt - seed.ageMinutes * 60_000).toISOString(),
      own: seed.role === 'student'
    });
    messagesByTrip.set(seed.tripId, list);
  }

  // Buses 1 to 4 run a trip from the start of the demo. The driver's bus starts idle.
  const runtimes = new Map<number, BusRuntime>();
  for (const bus of DEMO_BUSES) {
    runtimes.set(bus.id, {
      tripId: bus.tripActive ? demoTripId(bus.id) : null,
      startedAt,
      versionBase: (bus.tripActive ? 1 : 0) * VERSION_STRIDE + 1,
      lastSeq: 0
    });
  }

  const admin = seedAdminState(startedAt);
  const driverBus = admin.buses.find((bus) => bus.id === DEMO_DRIVER_BUS_ID);
  const driverRoute = admin.routes.find((route) => route.id === driverBus?.routeId);
  // Fleet snapshots, trip lists and reports all describe the same seeded trips.
  const tripLog: TripLogEntry[] = [];
  for (const assignment of admin.assignments) {
    const runtime = runtimes.get(assignment.busId);
    if (!runtime?.tripId) continue;
    tripLog.push({
      id: runtime.tripId, busId: assignment.busId, driverId: assignment.driverId, routeId: assignment.routeId,
      status: 'active', source: 'simulated', startedAt: new Date(runtime.startedAt).toISOString(), endedAt: null
    });
  }
  if (driverRoute) tripLog.push(
    { id: 301, busId: DEMO_DRIVER_BUS_ID, driverId: admin.visitorDriverId, routeId: driverRoute.id, status: 'ended', source: 'simulated', startedAt: new Date(startedAt - 26 * 3_600_000).toISOString(), endedAt: new Date(startedAt - 25.5 * 3_600_000).toISOString() },
    { id: 302, busId: DEMO_DRIVER_BUS_ID, driverId: admin.visitorDriverId, routeId: driverRoute.id, status: 'ended', source: 'simulated', startedAt: new Date(startedAt - 2 * 3_600_000).toISOString(), endedAt: new Date(startedAt - 1.5 * 3_600_000).toISOString() }
  );

  return {
    startedAt,
    transitions: 1,
    nextTripId: 500,
    runtimes,
    tripLog,
    savedRouteIds: [DEMO_ROUTES[0]!.id],
    trackedBus: null,
    boarding: { routeId: DEMO_ROUTES[0]!.id, stopId: DEMO_ROUTES[0]!.stops[1]!.id },
    readAnnouncementIds: new Set(),
    notificationPreferences: { trips: true, service: true, announcements: true, chat: false },
    messagesByTrip,
    lastReadMessageIdByTrip: new Map(),
    nextMessageId,
    driver: {
      incidents: [],
      nextIncidentId: 1,
      notifications: [{
        id: 1,
        kind: 'assigned',
        busCode: driverBus?.code ?? '',
        routeName: driverRoute?.name ?? '',
        firstStop: driverRoute?.stops[0]?.name ?? null,
        lastStop: driverRoute?.stops[driverRoute.stops.length - 1]?.name ?? null,
        createdAt: new Date(startedAt - 3 * 3_600_000).toISOString(),
        readAt: null,
        assignmentId: 1,
        assignmentActive: true
      }],
      occupancyByTrip: new Map()
    },
    admin
  };
}

let workspace: DemoWorkspace | null = null;
let expired = false;

/** Starts a fresh workspace with the seeded dataset. Called when the demo opens and on reset. */
export function startDemoWorkspace(nowMs: number = Date.now()): DemoWorkspace {
  expired = false;
  workspace = seededWorkspace(nowMs);
  return workspace;
}

/** The current workspace, or null after the visitor exits. Callers must check `isDemoExpired` first. */
export function currentWorkspace(): DemoWorkspace | null {
  return workspace;
}

/** Role switches must not silently give an expired session a new deadline. */
export function ensureDemoWorkspace(nowMs: number = Date.now()): void {
  if (!isDemoExpired(nowMs) && !workspace) startDemoWorkspace(nowMs);
}

export function endDemoWorkspace(): void {
  workspace = null;
  expired = false;
}

export function isDemoExpired(nowMs: number = Date.now()): boolean {
  if (workspace && nowMs - workspace.startedAt >= DEMO_SESSION_MS) {
    workspace = null;
    expired = true;
  }
  return expired;
}

export function announcementCreatedAt(ageMinutes: number, nowMs: number): string {
  return new Date(nowMs - ageMinutes * 60_000).toISOString();
}

/** Starts a simulated trip on an idle bus and returns its id. The caller checks the bus is idle first. */
export function beginTrip(ws: DemoWorkspace, busId: number, nowMs: number): number {
  const assignment = ws.admin.assignments.find(item => item.active && item.busId === busId);
  if (!assignment) throw new Error('A simulated trip requires an assignment.');
  ws.transitions += 1;
  const tripId = ws.nextTripId++;
  ws.runtimes.set(busId, { tripId, startedAt: nowMs, versionBase: ws.transitions * VERSION_STRIDE, lastSeq: 0 });
  ws.tripLog.unshift({ id: tripId, busId, driverId: assignment.driverId, routeId: assignment.routeId, status: 'active', source: 'simulated', startedAt: new Date(nowMs).toISOString(), endedAt: null });
  return tripId;
}

/** Ends the bus's current trip. Does nothing when the bus has no trip. */
export function finishTrip(ws: DemoWorkspace, busId: number, nowMs: number): void {
  const runtime = ws.runtimes.get(busId);
  if (!runtime || runtime.tripId === null) return;
  const entry = ws.tripLog.find((trip) => trip.id === runtime.tripId);
  if (entry) {
    entry.status = 'ended';
    entry.endedAt = new Date(nowMs).toISOString();
  }
  ws.transitions += 1;
  ws.runtimes.set(busId, { tripId: null, startedAt: nowMs, versionBase: ws.transitions * VERSION_STRIDE, lastSeq: 0 });
}
