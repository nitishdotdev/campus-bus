export const ROLES = ['student', 'driver', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const TELEMETRY_SOURCES = ['production', 'simulated'] as const;
export type TelemetrySource = (typeof TELEMETRY_SOURCES)[number];

/** Predefined incident types. Free text is limited to an optional note. */
export const INCIDENT_TYPES = ['BREAKDOWN', 'MEDICAL', 'ACCIDENT', 'DELAY', 'OTHER'] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export const INCIDENT_LABELS: Record<IncidentType, string> = {
  BREAKDOWN: 'Breakdown',
  MEDICAL: 'Medical emergency',
  ACCIDENT: 'Accident',
  DELAY: 'Significant delay',
  OTHER: 'Other'
};

/** Per-bus live state as broadcast to viewers. `version` only ever increases per bus. */
export interface BusPosition {
  lat: number;
  lng: number;
  accuracyM: number;
  headingDeg: number | null;
  speedMps: number | null;
  /** Device time of the fix (informational; may be skewed). */
  recordedAt: string;
  /** Server time the fix was accepted. Freshness is computed from this. */
  receivedAt: string;
}

export interface BusLive {
  busId: number;
  busCode: string;
  busStatus?: 'active' | 'disabled';
  capacity?: number;
  registrationNumber?: string | null;
  driverName?: string | null;
  passengerCount?: number | null;
  routeId: number | null;
  routeCode: string | null;
  tripId: number | null;
  tripActive: boolean;
  source: TelemetrySource | null;
  nextStopIndex: number;
  stopCount: number;
  /** Stop names are shown for the next stop only; the full list comes from the route. */
  nextStopName: string | null;
  completed: boolean;
  forecast?: {
    generatedAt: string;
    expiresAt: string;
    method: 'ordered-stops';
    confidence: 'low';
    stops: { position: number; remainingM: number; etaS: number; arrivalAt: string; uncertaintyS: number }[];
  } | null;
  etaToNextStopS: number | null;
  etaUncertaintyS: number | null;
  position: BusPosition | null;
  version: number;
  serverTime: string;
}
