import {
  DEMO_ANNOUNCEMENTS, DEMO_BUSES, DEMO_CAMPUS, DEMO_ROUTES, DEMO_SERVICE_NOTICES,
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
  status: 'active' | 'inactive';
  archived: boolean;
  stops: DemoStopFixture[];
  schedules: { id: number; departureTime: string; direction: string; days: number[] }[];
}

export interface AdminBus {
  id: number;
  code: string;
  capacity: number;
  registrationNumber: string;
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
  status: 'active' | 'suspended';
  archived: boolean;
}

export interface AdminAssignment {
  id: number;
  driverId: number;
  busId: number;
  active: boolean;
  createdAtMs: number;
}

export interface AdminAnnouncement {
  id: number;
  title: string;
  body: string;
  severity: 'info' | 'alert';
  createdAtMs: number;
  archived: boolean;
}

export interface AdminServiceNotice {
  id: number;
  routeId: number;
  scheduleId: number;
  status: 'delayed' | 'cancelled';
  note: string;
}

export interface AdminAuditEntry {
  id: number;
  action: string;
  target: string;
  createdAtMs: number;
}

export interface AdminCampusSettings {
  name: string;
  transportEmail: string;
  studentSelfSignup: boolean;
}

export interface DemoAdminState {
  /** The visitor's own driver account is the one assigned to the demo driver bus. */
  visitorDriverId: number;
  buses: AdminBus[];
  routes: AdminRoute[];
  drivers: AdminDriver[];
  assignments: AdminAssignment[];
  announcements: AdminAnnouncement[];
  serviceNotices: AdminServiceNotice[];
  /** Admin workflow state for driver incidents. The incident records themselves live in driver state. */
  incidentStatus: Map<number, 'open' | 'resolved'>;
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
  nextNoticeId: number;
}

/** Driver account id of the visitor. Fixed so the driver view and the Admin view agree on who they are. */
export const VISITOR_DRIVER_ID = 9;

/** Seeds the Admin records from the synthetic fixtures. Pure: the same start time always yields the same data. */
export function seedAdminState(startedAt: number): DemoAdminState {
  const routes: AdminRoute[] = DEMO_ROUTES.map((route) => ({
    id: route.id,
    code: route.code,
    name: route.name,
    status: 'active',
    archived: false,
    stops: route.stops.map((stop) => ({ ...stop })),
    schedules: route.schedules.map((schedule) => ({ ...schedule, days: [...schedule.days] }))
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
  drivers.push({ id: VISITOR_DRIVER_ID, name: 'Demo Driver', email: 'driver@demo.example', status: 'active', archived: false });

  const assignments: AdminAssignment[] = [
    { id: 1, driverId: VISITOR_DRIVER_ID, busId: 5, active: true, createdAtMs: startedAt - 3 * 3_600_000 }
  ];
  for (const bus of DEMO_BUSES) {
    if (bus.id === 5) continue;
    assignments.push({ id: assignments.length + 1, driverId: bus.id, busId: bus.id, active: true, createdAtMs: startedAt - 30 * 86_400_000 });
  }

  const announcements: AdminAnnouncement[] = DEMO_ANNOUNCEMENTS.map((item) => ({
    id: item.id,
    title: item.title,
    body: item.body,
    severity: item.severity,
    createdAtMs: startedAt - item.ageMinutes * 60_000,
    archived: false
  }));

  const serviceNotices: AdminServiceNotice[] = DEMO_SERVICE_NOTICES.map((notice) => ({
    id: notice.id,
    routeId: notice.routeId,
    scheduleId: notice.scheduleId,
    status: notice.status,
    note: notice.note
  }));

  const audit: AdminAuditEntry[] = [
    { id: 1, action: 'bus.created', target: 'CB-05', createdAtMs: startedAt - 30 * 86_400_000 },
    { id: 2, action: 'assignment.created', target: 'CB-05 to Demo Driver', createdAtMs: startedAt - 3 * 3_600_000 }
  ];

  return {
    visitorDriverId: VISITOR_DRIVER_ID,
    buses,
    routes,
    drivers,
    assignments,
    announcements,
    serviceNotices,
    incidentStatus: new Map(),
    audit,
    campus: { name: DEMO_CAMPUS.name, transportEmail: DEMO_CAMPUS.transportEmail, studentSelfSignup: true },
    nextBusId: DEMO_BUSES.length + 1,
    nextRouteId: DEMO_ROUTES.length + 1,
    nextStopId: 1000,
    nextScheduleId: 1000,
    nextDriverId: VISITOR_DRIVER_ID + 1,
    nextAssignmentId: assignments.length + 1,
    nextAnnouncementId: DEMO_ANNOUNCEMENTS.length + 1,
    nextAuditId: audit.length + 1,
    nextNoticeId: DEMO_SERVICE_NOTICES.length + 1
  };
}

/** Driver display name for a bus from its active assignment, or null when no driver is assigned. */
export function assignedDriverName(admin: DemoAdminState, busId: number): string | null {
  const assignment = admin.assignments.find((item) => item.active && item.busId === busId);
  if (!assignment) return null;
  return admin.drivers.find((driver) => driver.id === assignment.driverId)?.name ?? null;
}

/** Appends an audit entry. Every Admin mutation records one, so the Activity page reflects the demo. */
export function recordAudit(admin: DemoAdminState, action: string, target: string, nowMs: number): void {
  admin.audit.unshift({ id: admin.nextAuditId++, action, target, createdAtMs: nowMs });
}
