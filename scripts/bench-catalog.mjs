// Run after npm run build:api. Isolate JS assembly from SQL and network time.
import { listRoutes } from '../server/dist/services/catalog.js';
import assert from 'node:assert/strict';

for (const size of [1, 50, 250]) {
  const routes = Array.from({ length: size }, (_, id) => ({ id, code: String(id), name: 'Route', status: 'active' }));
  const stops = routes.flatMap(({ id }) => Array.from({ length: 40 }, (_, position) =>
    ({ route_id: id, position, id: id * 40 + position, name: 'Stop', lat: 28, lng: 77 })));
  const schedules = routes.map(({ id }) => ({ route_id: id, id, departure_time: '08:00:00', days: [1] }));
  const db = { query: async sql => ({ rows: sql.includes('FROM routes') ? routes : sql.includes('FROM stops') ? stops : schedules }) };
  const times = [];
  for (let i = -30; i < 200; i++) {
    const start = performance.now();
    const result = await listRoutes(db, { includeDisabled: false });
    if (i >= 0) times.push(performance.now() - start);
    assert.equal(result.at(-1).stops.at(-1).id, stops.length - 1);
    assert.equal(result.at(-1).schedules[0].id, size - 1);
  }
  times.sort((a, b) => a - b);
  console.log(size, 'routes, ms p50/p95/p99', times[99], times[189], times[197]);
}
