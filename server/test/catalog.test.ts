import { expect, it, vi } from 'vitest';
import { listRoutes } from '../src/services/catalog.js';

it('keeps ordered children on their own route even with interleaved departures', async () => {
  for (const count of [0, 1, 2, 17, 100]) {
    const routes = Array.from({ length: count }, (_, i) => ({ id: count - i, code: String(i), name: 'R', status: 'active' }));
    const stops = routes.flatMap(({ id }) => [0, 1].map(position =>
      ({ route_id: id, id: id * 2 + position, position, name: 'S', lat: 28, lng: 77 })));
    const schedules = ['08:15:00', '17:20:00'].flatMap(departure_time => routes.filter(r => r.id % 2).map(({ id }) =>
      ({ route_id: id, id, departure_time, arrival_time: null, direction: null, days: [1] })));
    const query = vi.fn().mockResolvedValueOnce({ rows: routes }).mockResolvedValueOnce({ rows: stops })
      .mockResolvedValueOnce({ rows: schedules });
    const result = await listRoutes({ query }, { includeDisabled: false });
    expect(query).toHaveBeenCalledTimes(count ? 3 : 1);
    expect(result.map(r => r.id)).toEqual(routes.map(r => r.id));
    for (const route of result) {
      expect(route.stops.map(s => s.id)).toEqual([route.id * 2, route.id * 2 + 1]);
      expect(route.schedules.map(s => [s.id, s.departureTime, s.arrivalTime])).toEqual(
        route.id % 2 ? [[route.id, '08:15', null], [route.id, '17:20', null]] : []);
    }
  }
});
