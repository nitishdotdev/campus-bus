import type { BusLive, TrackingStatus } from '@campusbus/shared';

/** Project the server's timestamps without mutating the versioned socket store. */
export function currentForecast<T extends BusLive>(bus: T, status: TrackingStatus, now: number): T {
  const forecast = bus.forecast;
  if (bus.atStopPosition != null && (!bus.tripActive || status !== 'LIVE')) {
    return { ...bus, atStopPosition: null, forecast: null, etaToNextStopS: null, etaUncertaintyS: null };
  }
  if (!forecast && bus.etaToNextStopS === null && bus.etaUncertaintyS === null) return bus;
  if (!bus.tripActive || bus.completed || status !== 'LIVE' || !forecast || !(Date.parse(forecast.expiresAt) > now)) {
    // Expiry is exclusive. A location can still be labelled live on the
    // exact boundary, but a prediction is no longer valid at that instant.
    const expired = forecast && bus.tripActive && !bus.completed && Date.parse(forecast.expiresAt) <= now;
    return { ...bus, ...(expired && bus.forecastState === 'moving' ? { forecastState: 'stale' as const } : {}),
      forecast: null, etaToNextStopS: null, etaUncertaintyS: null };
  }
  const stops = forecast.stops.map(stop => ({
    ...stop, etaS: Math.max(0, Math.ceil((Date.parse(stop.arrivalAt) - now) / 1000))
  }));
  return { ...bus, forecast: { ...forecast, stops }, etaToNextStopS: stops[0]?.etaS ?? null };
}

/** Same rounding in every dashboard. A stop remains pending until confirmed by the server. */
export function arrivalLabel(seconds: number | null | undefined, uncertainty?: number | null, confidence: 'low' | 'medium' = 'low'): string {
  if (seconds == null || !Number.isFinite(seconds)) return 'Unavailable';
  const time = seconds < 60 ? 'Under 1 min' : `~${Math.round(seconds / 60)} min`;
  return uncertainty == null ? time : `${time} (±${Math.ceil(uncertainty / 60)} min) · ${confidence === 'medium' ? 'Medium' : 'Low'} confidence`;
}
