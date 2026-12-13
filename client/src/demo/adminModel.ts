import {
  DEMO_ANNOUNCEMENTS, DEMO_BUSES, DEMO_CAMPUS, DEMO_ROUTES, DEMO_SERVICE_NOTICES, DEMO_VISITOR_DRIVER_NAME,
  type DemoStopFixture
} from './fixtures';

// Mutable College Admin records for the visitor's demo workspace. Every Admin mutation changes these
// records and nothing else: they are seeded from the synthetic fixtures when the workspace starts and are
// discarded on reset or exit. The Student, Driver and fleet views read the same records, so an Admin change
// is visible in every role that depends on it.

export interface AdminRoute {
  id: number;
  code: string;
  name: string;
  status: 'active' | 'disabled';
  archived: boolean;
  stops: DemoStopFixture[];
  schedules: AdminSchedule[];
}

export interface AdminSchedule {
  id: number;
  departureTime: string;
  arrivalTime: string | null;
  direction: string | null;
  days: number[];
}

export interface AdminBus {
  id: number;
  code: string;
  capacity: number;
  registrationNumber: string | null;
  routeId: number | null;
  /** Matches the shared BusLive status. A disabled bus cannot start a trip. */
  status: 'active' | 'disabled';
  archived: boolean;
  /** Simulation parameter only. Admin edits never change it. */
  baseSpeedMps: number;
}

export interface AdminDriver {
  id: number;
  name: string;
  email: string;
  status: 'active' | 'disabled';
  archived: boolean;
}

export interface AdminAssignment {
  acknowledgedAt?: string;
  id: number;
  driverId: number;
  busId: number;
  routeId: number;
  active: boolean;
  createdAtMs: number;
  endedAtMs: number | null;
}

export interface AdminAnnouncement {
  id: number;
  title: string;
  body: string;
  severity: 'info' | 'alert';
  published: boolean;
  expiresAtMs: number | null;
  createdAtMs: number;
  archived: boolean;
}

export interface AdminServiceNotice {
  id: number;
  routeId: number;
  scheduleId: number;
  serviceDate: string;
  status: 'delayed' | 'cancelled';
  note: string;
}

export interface AdminChatReport {
  messageId: number;
  body: string;
  reason: string;
  createdAtMs: number;
  reporterId: number;
}

export interface AdminAuditEntry {
  id: number;
  action: string;
  entity: string;
  entityId: number | null;
  createdAtMs: number;
}

export interface AdminCampusSettings {
  name: string;
  transportEmail: string | null;
  chatRetentionDays: number;
}

export interface DemoAdminState {
  visitorDriverId: number;
  buses: AdminBus[];
  routes: AdminRoute[];
  drivers: AdminDriver[];
  assignments: AdminAssignment[];
  announcements: AdminAnnouncement[];
  serviceNotices: AdminServiceNotice[];
  chatReports: AdminChatReport[];
  /** Admin workflow state for driver incidents. The incident records themselves live in driver state. */
  incidentStatus: Map<number, { status: 'open' | 'resolved'; resolvedAtMs: number | null }>;
  audit: AdminAuditEntry[];
  campus: AdminCampusSettings;
  nextBusId: number;
  nextRouteId: number;
  nextStopId: number;
  nextScheduleId: number;
  nextDriverId: number;
  nextAssignmentId: number;
  nextAnnouncementId: number;
  nextAuditId: number;
}

/** Driver account id of the visitor. Fixed so the driver view and the Admin view agree on who they are. */
export const VISITOR_DRIVER_ID = 9;

/** The visitor's driver account is assigned to this bus at the start of the demo. */
const VISITOR_BUS_ID = 5;

/** Seeds the Admin records from the synthetic fixtures. Pure: the same start time always yields the same data. */
export function demoServiceDate(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(nowMs);
}

export function seedAdminState(startedAt: number): DemoAdminState {
  const routes: AdminRoute[] = DEMO_ROUTES.map((route) => ({
    id: route.id,
    code: route.code,
    name: route.name,
    status: 'active',
    archived: false,
    stops: route.stops.map((stop) => ({ ...stop })),
    schedules: route.schedules.map((schedule) => ({
      id: schedule.id,
      departureTime: schedule.departureTime,
      arrivalTime: null,
      direction: schedule.direction,
      days: [...schedule.days]
    }))
  }));

  const buses: AdminBus[] = DEMO_BUSES.map((bus) => ({
    id: bus.id,
    code: bus.code,
    capacity: bus.capacity,
    registrationNumber: bus.registrationNumber,
    routeId: bus.routeId,
    status: 'active',
    archived: false,
    baseSpeedMps: bus.baseSpeedMps
  }));

  // Drivers 1 to 8 match the fixture bus driver names. Bus 5 belongs to the visitor, so driver 5 starts unassigned.
  const drivers: AdminDriver[] = DEMO_BUSES.map((bus) => ({
    id: bus.id,
    name: bus.driverName,
    email: `driver${bus.id}@demo.example`,
    status: 'active',
    archived: false
  }));
  drivers.push({ id: VISITOR_DRIVER_ID, name: DEMO_VISITOR_DRIVER_NAME, email: 'driver@demo.example', status: 'active', archived: false });

  const visitorBus = DEMO_BUSES.find((bus) => bus.id === VISITOR_BUS_ID);
  const assignments: AdminAssignment[] = [
    {
      id: 1,
      driverId: VISITOR_DRIVER_ID,
      busId: VISITOR_BUS_ID,
      routeId: visitorBus?.routeId ?? DEMO_ROUTES[0]!.id,
      active: true,
      createdAtMs: startedAt - 3 * 3_600_000,
      endedAtMs: null
    }
  ];
  for (const bus of DEMO_BUSES) {
    if (bus.id === VISITOR_BUS_ID) continue;
    assignments.push({
      id: assignments.length + 1,
      driverId: bus.id,
      busId: bus.id,
      routeId: bus.routeId,
      active: true,
      createdAtMs: startedAt - 30 * 86_400_000,
      endedAtMs: null
    });
  }

  const announcements: AdminAnnouncement[] = DEMO_ANNOUNCEMENTS.map((item) => ({
    id: item.id,
    title: item.title,
    body: item.body,
    severity: item.severity,
    published: true,
    expiresAtMs: null,
    createdAtMs: startedAt - item.ageMinutes * 60_000,
    archived: false
  }));

  const serviceNotices: AdminServiceNotice[] = DEMO_SERVICE_NOTICES.map((notice) => ({
    id: notice.id,
    routeId: notice.routeId,
    scheduleId: notice.scheduleId,
    serviceDate: demoServiceDate(startedAt),
    status: notice.status,
    note: notice.note
  }));

  const audit: AdminAuditEntry[] = [
    { id: 1, action: 'bus.created', entity: 'bus', entityId: 5, createdAtMs: startedAt - 30 * 86_400_000 },
    { id: 2, action: 'assignment.created', entity: 'assignment', entityId: 1, createdAtMs: startedAt - 3 * 3_600_000 }
  ];

  return {
    visitorDriverId: VISITOR_DRIVER_ID,
    buses,
    routes,
    drivers,
    assignments,
    announcements,
    serviceNotices,
    chatReports: [
      { messageId: 2, body: 'Simulated message reported for review.', reason: 'Off topic', createdAtMs: startedAt - 20 * 60_000, reporterId: 1 }
    ],
    incidentStatus: new Map(),
    audit,
    campus: { name: DEMO_CAMPUS.name, transportEmail: DEMO_CAMPUS.transportEmail, chatRetentionDays: 30 },
    nextBusId: DEMO_BUSES.length + 1,
    nextRouteId: DEMO_ROUTES.length + 1,
    nextStopId: 1000,
    nextScheduleId: 1000,
    nextDriverId: VISITOR_DRIVER_ID + 1,
    nextAssignmentId: assignments.length + 1,
    nextAnnouncementId: DEMO_ANNOUNCEMENTS.length + 1,
    nextAuditId: audit.length + 1
  };
}

/** The bus the visitor's driver account is actively assigned to, or null when they have no active assignment. */
export function visitorBusId(admin: DemoAdminState): number | null {
  const assignment = admin.assignments.find((item) => item.active && item.driverId === admin.visitorDriverId);
  return assignment?.busId ?? null;
}

/** The id of the visitor's active assignment, or null when Admin has ended it. */
export function visitorAssignmentId(admin: DemoAdminState): number | null {
  return admin.assignments.find((item) => item.active && item.driverId === admin.visitorDriverId)?.id ?? null;
}

/** Driver display name for a bus from its active assignment, or null when no driver is assigned. */
export function assignedDriverName(admin: DemoAdminState, busId: number): string | null {
  const assignment = admin.assignments.find((item) => item.active && item.busId === busId);
  if (!assignment) return null;
  return admin.drivers.find((driver) => driver.id === assignment.driverId)?.name ?? null;
}

/** Appends an audit entry. Secrets such as temporary passwords are never passed in here. */
export function recordAudit(admin: DemoAdminState, action: string, entity: string, entityId: number | null, nowMs: number): void {
  admin.audit.unshift({ id: admin.nextAuditId++, action, entity, entityId, createdAtMs: nowMs });
}
