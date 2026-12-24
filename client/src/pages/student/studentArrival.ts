import type { BusLive, StopForecast, TrackingStatus } from '@campusbus/shared';

/** Only a fresh server-confirmed dwell distinguishes being at a stop from having passed it. */
export function atStop(bus: BusLive, status: TrackingStatus, position: number) {
  return bus.tripActive && status === 'LIVE' && bus.atStopPosition === position;
}

export function arrivalRange(stop: StopForecast) {
  const earliest = Math.max(0, Math.floor((stop.etaS - stop.uncertaintyS) / 60));
  const latest = Math.ceil((stop.etaS + stop.uncertaintyS) / 60);
  if (latest <= 1) return 'Within 1 min';
  return earliest === 0 ? `Within ${latest} min` : `${earliest}–${latest} min`;
}

export function forecastDetail(bus: BusLive, stop: StopForecast) {
  const confidence = (stop.confidence ?? bus.forecast?.confidence) === 'medium' ? 'Medium' : 'Low';
  const trend = stop.trend === 'later' ? ' · Trending later' : stop.trend === 'earlier' ? ' · Trending earlier' : '';
  return `${confidence} confidence${stop.historyUsed ? ' · Uses past trips' : ''}${trend}`;
}

export function stopArrival(bus: BusLive, status: TrackingStatus, position = bus.nextStopIndex) {
  if (!bus.tripActive) return 'No active trip';
  if (atStop(bus, status, position)) return 'At stop';
  if (position < bus.nextStopIndex) {
    if (!bus.completed && status !== 'LIVE' && position === bus.nextStopIndex - 1) return 'Last reached · signal unavailable';
    return 'Already passed';
  }
  if (bus.completed) return 'Route complete';
  if (status === 'OFFLINE') return 'Offline · No reliable ETA';
  if (status === 'STALE' || bus.forecastState === 'stale') return 'Last known GPS · ETA unavailable';
  if (status === 'DEGRADED' || bus.forecastState === 'poor-accuracy') return 'Weak GPS · ETA unavailable';
  if (status !== 'LIVE' || !bus.position) return 'Waiting for bus GPS';
  const forecast = bus.forecast?.stops.find(item => item.position === position);
  if (forecast) {
    const approaching = position === bus.nextStopIndex && forecast.remainingM <= 500;
    return `${approaching ? 'Approaching · ' : ''}${arrivalRange(forecast)} · ${forecastDetail(bus, forecast)}`;
  }
  if (bus.forecastState === 'off-course') return 'Away from route · ETA unavailable';
  if (bus.forecastState === 'stationary' || (bus.position.speedMps != null && bus.position.speedMps < 0.5)) {
    return 'Stationary · ETA unavailable';
  }
  return 'ETA unavailable';
}

export function serviceRank(bus: BusLive, status: TrackingStatus) {
  if (!bus.tripActive) return 4;
  if (bus.completed) return 3;
  return status === 'LIVE' ? 0 : bus.position ? 1 : 2;
}

/** Prefer an arrival at the requested stop, then the earliest real forecast for that stop. */
export function suggestedService(
  buses: BusLive[], statusOf: (bus: BusLive) => TrackingStatus, boarding?: number
): BusLive | null {
  let chosen: BusLive | null = null;
  let best = Infinity;
  for (const bus of buses) {
    if (!bus.tripActive || bus.busStatus === 'disabled') continue;
    const status = statusOf(bus);
    if (boarding != null && atStop(bus, status, boarding)) return bus;
    if (bus.completed) continue;
    const eta = bus.forecast?.stops.find(stop => stop.position === boarding)?.etaS;
    const rank = boarding != null && bus.nextStopIndex > boarding ? 10 : 0;
    const score = rank + (eta != null && status === 'LIVE' ? eta / (1 + eta) : 1 + serviceRank(bus, status));
    if (score < best) { best = score; chosen = bus; }
  }
  return chosen;
}
