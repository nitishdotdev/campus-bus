import { DEMO_CHAT_SEED, DEMO_ROUTES } from './fixtures';

// Per-visitor demo workspace. It lives in memory in this tab only: nothing is written to storage,
// nothing is sent to the server, and it disappears when the visitor exits, resets or the session expires.

/** A demo session ends this long after it starts. Checked on every request, not only in the interface. */
export const DEMO_SESSION_MS = 30 * 60 * 1000;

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

export interface DemoWorkspace {
  startedAt: number;
  savedRouteIds: number[];
  boarding: { routeId: number; stopId: number | null } | null;
  readAnnouncementIds: Set<number>;
  notificationPreferences: DemoNotificationPreferences;
  messagesByTrip: Map<number, DemoMessage[]>;
  lastReadMessageIdByTrip: Map<number, number>;
  nextMessageId: number;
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
  return {
    startedAt,
    savedRouteIds: [DEMO_ROUTES[0].id],
    boarding: { routeId: DEMO_ROUTES[0].id, stopId: DEMO_ROUTES[0].stops[1].id },
    readAnnouncementIds: new Set(),
    notificationPreferences: { trips: true, service: true, announcements: true, chat: false },
    messagesByTrip,
    lastReadMessageIdByTrip: new Map(),
    nextMessageId
  };
}

let workspace: DemoWorkspace | null = null;

/** Starts a fresh workspace with the seeded dataset. Called when the demo opens and on reset. */
export function startDemoWorkspace(nowMs: number = Date.now()): DemoWorkspace {
  workspace = seededWorkspace(nowMs);
  return workspace;
}

/** The current workspace, or null after the visitor exits. Callers must check `isDemoExpired` first. */
export function currentWorkspace(): DemoWorkspace | null {
  return workspace;
}

/** Starts a workspace only when none is running or the running one has expired. */
export function ensureDemoWorkspace(nowMs: number = Date.now()): void {
  if (!workspace || isDemoExpired(nowMs)) startDemoWorkspace(nowMs);
}

export function endDemoWorkspace(): void {
  workspace = null;
}

export function isDemoExpired(nowMs: number = Date.now()): boolean {
  return workspace !== null && nowMs - workspace.startedAt >= DEMO_SESSION_MS;
}

export function announcementCreatedAt(ageMinutes: number, nowMs: number): string {
  return new Date(nowMs - ageMinutes * 60_000).toISOString();
}
