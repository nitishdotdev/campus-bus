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

export type ForecastState = 'moving' | 'stationary' | 'stale' | 'poor-accuracy' | 'off-course'
  | 'unavailable' | 'completed' | 'no-fix' | 'inactive';

export interface StopForecast {
  position: number;
  remainingM: number;
  etaS: number;
  arrivalAt: string;
  uncertaintyS: number;
  /** Historical segment evidence contributed to this projection. */
  historyUsed?: boolean;
  confidence?: 'low' | 'medium';
  /** Direction of change implied by recent approach speeds, when measurable. */
  trend?: 'earlier' | 'later' | 'steady';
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
  /** Last confirmed stop during a fresh dwell, cleared on departure. */
  atStopPosition?: number | null;
  /** Snapshot at serverTime. Clients still expire stale predictions locally. */
  forecastState?: ForecastState;
  forecast?: {
    generatedAt: string;
    expiresAt: string;
    method: 'ordered-stops';
    confidence: 'low' | 'medium';
    stops: StopForecast[];
  } | null;
  etaToNextStopS: number | null;
  etaUncertaintyS: number | null;
  position: BusPosition | null;
  version: number;
  serverTime: string;
}
