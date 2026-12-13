import { currentWorkspace } from '../demo/store';
import { isDemoPath } from './api';

/**
 * The bus a student chose to track, remembered per signed-in user on this browser.
 * The stored value is a hint only. Before use it must match a bus the server returns for the student's
 * college right now (see the dashboard's validation), so a deleted, disabled or reassigned bus is never shown.
 */
export interface TrackedBusChoice {
  busId: number;
  routeId: number;
}

const keyFor = (userId: number) => `campusbus.trackedBus.v1.${userId}`;

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** The stored choice, or null when nothing is stored or the stored value is malformed. Storage errors are ignored. */
export function readTrackedBus(userId: number): TrackedBusChoice | null {
  if (isDemoPath()) return currentWorkspace()?.trackedBus ?? null;
  try {
    const raw = window.localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TrackedBusChoice>;
    if (!isPositiveInteger(parsed.busId) || !isPositiveInteger(parsed.routeId)) return null;
    return { busId: parsed.busId, routeId: parsed.routeId };
  } catch {
    return null;
  }
}

export function saveTrackedBus(userId: number, choice: TrackedBusChoice): void {
  if (isDemoPath()) {
    const workspace = currentWorkspace();
    if (workspace) workspace.trackedBus = choice;
    return;
  }
  try {
    window.localStorage.setItem(keyFor(userId), JSON.stringify(choice));
  } catch {
    // Private browsing or a full quota: the selection still works for this visit.
  }
}

export function clearTrackedBus(userId: number): void {
  if (isDemoPath()) {
    const workspace = currentWorkspace();
    if (workspace) workspace.trackedBus = null;
    return;
  }
  try {
    window.localStorage.removeItem(keyFor(userId));
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}
