import { haversineMeters, type TelemetrySource } from '@campusbus/shared';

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
    headingDeg: p.coords.heading !== null && p.coords.heading >= 0 && p.coords.heading <= 360 ? p.coords.heading : null,
    speedMps: p.coords.speed !== null && p.coords.speed >= 0 && p.coords.speed <= 60 ? p.coords.speed : null,
    timestampMs: p.timestamp
  };
}

/** Development only. Hold at each stop for three intervals, then stay at the terminus. */
export function* simulatedPath(stops: { lat: number; lng: number }[], intervalMs: number) {
  for (const [index, stop] of stops.entries()) {
    for (let dwell = 0; dwell < 4; dwell++) yield { ...stop, speedMps: 0 };
    const next = stops[index + 1];
    if (!next) return;
    const distance = haversineMeters(stop, next);
    const steps = Math.max(1, Math.ceil(distance / (8 * intervalMs / 1000)));
    for (let step = 1; step < steps; step++) {
      yield {
        lat: stop.lat + (next.lat - stop.lat) * step / steps,
        lng: stop.lng + (next.lng - stop.lng) * step / steps,
        speedMps: distance / steps * 1000 / intervalMs
      };
    }
  }
}

export type { TelemetrySource };
