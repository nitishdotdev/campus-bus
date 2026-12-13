import { expect, it } from 'vitest';
import { toBusLive, type LiveRow } from '../src/services/live.js';

it('projects a bounded next-stop ETA from a delayed fast fix, then clears all estimates at capture expiry', () => {
  const now = Date.UTC(2026, 0, 1);
  const row: LiveRow = {
    bus_id: 7, bus_code: 'CB-07', bus_status: 'active',
    capacity: 40, registration_number: null, passenger_count: 12, driver_name: null,
    route_id: 3, route_code: 'N3', trip_id: 9, source: 'production', version: 43,
    trip_active: true, next_stop_index: 2, stop_count: 3,
    next_stop_name: 'Transfer stop', next_lat: 60, next_lng: 24.02,
    lat: 60, lng: 24, speed_mps: 30, accuracy_m: 5, heading_deg: 90,
    recorded_at: new Date(now - 5_000), received_at: new Date(now),
    recent: [{ lat: 60, lng: 24, speed: 30, accuracy: 5, time: now - 5_000 }],
    upcoming: [{ lat: 60, lng: 24.02, position: 2 }]
  };

  // At 60°N a degree of longitude spans about 55.6 km. The leg is ~1,112 m,
  // so the forecast's 20 m/s ceiling gives 55.6 seconds, not 37 seconds.
  const live = toBusLive(row, now);
  expect(live).toMatchObject({ busId: 7, tripId: 9, nextStopIndex: 2, nextStopName: 'Transfer stop' });
  const stop = live.forecast?.stops[0];
  expect(stop?.remainingM).toBeGreaterThan(1_105);
  expect(stop?.remainingM).toBeLessThan(1_120);
  expect(stop?.etaS).toBe(56);
  expect(live.etaToNextStopS).toBe(56);
  expect(live.etaUncertaintyS).toBe(88);
  expect(toBusLive(row, now + 9_999).etaToNextStopS).toBe(56);
  expect(toBusLive(row, now + 10_000)).toMatchObject({
    forecast: null, etaToNextStopS: null, etaUncertaintyS: null
  });
});
