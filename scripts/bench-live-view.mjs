// Node 22. Run after building shared. Simulate repeated REST/socket snapshots.
import assert from 'node:assert/strict';
import { LiveBusView } from '../shared/dist/liveView.js';

for (const size of [30, 250, 1000]) {
  const view = new LiveBusView(() => true);
  const fleet = Array.from({ length: size }, (_, busId) => ({ busId, version: 5 }));
  view.snapshot(fleet, 0);
  const initial = view.state();
  const times = [];
  for (let i = -20; i < 100; i++) {
    const start = process.cpuUsage();
    for (let j = 0; j < 50; j++) view.snapshot(fleet, 0);
    const { user, system } = process.cpuUsage(start);
    if (i >= 0) times.push((user + system) / 50);
    assert.equal(view.state(), initial);
  }
  times.sort((a, b) => a - b);
  console.log(size, 'buses, CPU microseconds per unchanged snapshot p50/p95/p99', times[49], times[94], times[98]);
}
