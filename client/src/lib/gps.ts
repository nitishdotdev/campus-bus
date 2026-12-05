import type { TelemetrySource } from '@campusbus/shared';

export interface Fix {
  lat: number;
  lng: number;
  accuracyM: number;
  headingDeg: number | null;
  speedMps: number | null;
  /** Device timestamp of the fix (ms). */
  timestampMs: number;
}

export type GpsPermission = 'unknown' | 'prompt' | 'granted' | 'denied' | 'unsupported' | 'insecure';

/** Converts a Geolocation position into the telemetry shape used by the API. */
export function fromPosition(p: GeolocationPosition): Fix {
  return {
    lat: p.coords.latitude,
    lng: p.coords.longitude,
    accuracyM: p.coords.accuracy,
    headingDeg: Number.isFinite(p.coords.heading) ? p.coords.heading : null,
    speedMps: Number.isFinite(p.coords.speed) ? p.coords.speed : null,
    timestampMs: p.timestamp
  };
}

/**
 * Development-only simulated route. Walks straight lines between ordered stops at
 * about 8 m/s, looping. Used only for trips created with source "simulated".
 */
export function simulatedPath(stops: { lat: number; lng: number }[], stepsPerLeg = 20): { lat: number; lng: number }[] {
  const points: { lat: number; lng: number }[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    for (let s = 0; s < stepsPerLeg; s++) {
      const t = s / stepsPerLeg;
      points.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
    }
  }
  const last = stops[stops.length - 1];
  if (last) points.push({ lat: last.lat, lng: last.lng });
  return points;
}

export type { TelemetrySource };
