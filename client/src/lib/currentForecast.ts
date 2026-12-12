import type { BusLive, TrackingStatus } from '@campusbus/shared';

/** Project the server's timestamps without mutating the versioned socket store. */
export function currentForecast<T extends BusLive>(bus: T, status: TrackingStatus, now: number): T {
  const forecast = bus.forecast;
  if (!bus.tripActive || bus.completed || status !== 'LIVE' || !forecast || Date.parse(forecast.expiresAt) <= now) {
    return { ...bus, forecast: null, etaToNextStopS: null, etaUncertaintyS: null };
  }
  const stops = forecast.stops.map(stop => ({
    ...stop, etaS: Math.max(0, Math.ceil((Date.parse(stop.arrivalAt) - now) / 1000))
  }));
  return { ...bus, forecast: { ...forecast, stops }, etaToNextStopS: stops[0]?.etaS ?? null };
}
