import { createContext, useContext } from 'react';
import type { BusLive, TrackingStatus } from '@campusbus/shared';

/**
 * One live fleet subscription for the whole administrator area, provided by AdminLayout.
 * Pages read from it instead of opening their own socket.
 */
export interface AdminLive {
  /** Every bus the administrator may see, sorted by bus code. */
  buses: BusLive[];
  /** The live fleet subscription has received its authoritative snapshot. */
  connected: boolean;
  /** The transport is open; the fleet subscription may still be waiting on its snapshot. */
  transportConnected: boolean;
  /** The first snapshot has arrived. */
  loaded: boolean;
  /** Last live-link error message, or null. */
  error: string | null;
  /** Tracking status derived from the shared freshness rules. */
  statusOf: (bus: BusLive) => TrackingStatus;
  /** Clock used for freshness; advances once per second. */
  nowMs: number;
}

export const AdminLiveContext = createContext<AdminLive | null>(null);

export function useAdminLive(): AdminLive {
  const value = useContext(AdminLiveContext);
  if (!value) throw new Error('useAdminLive must be used inside the administrator layout.');
  return value;
}
