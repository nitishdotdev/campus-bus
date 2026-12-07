# CampusBus pre-launch performance evidence

Baseline: `d196249`; Node 22.23.5, lockfile build in the isolated Linux cloud
workspace. Sizes below are Vite's reported transfer estimates; they are not
load times or field Web Vitals.

| Baseline artifact | Raw | gzip |
|---|---:|---:|
| Main JavaScript | 326.87 kB | 103.01 kB |
| Leaflet vendor chunk | 149.57 kB | 43.30 kB |
| Realtime client chunk | 46.24 kB | 14.60 kB |

Keep Leaflet and the realtime client out of the critical public-route payload.
Build chunk separation alone does not prove what a particular browser fetches.
The public/proxied readiness spot-check returned 200 after an earlier cold-start
loading response; this is not a p95 result and does not justify upgrading plans.

## Missing measurement, not passed

No representative field LCP/INP/CLS data or authorized multi-college workload was
available. The acceptance targets are LCP ≤2.5 s, INP ≤200 ms, and CLS ≤0.1 at the
75th percentile where enough field data exists. No target is marked achieved.
Record build, device, network, route, fixture scale, warm/cold state, and sample
count. Build a synthetic dataset, not a production dump copied to an agent.

Measure public navigation separately from initial dashboard load, Available
Buses, map initialization, bus selection, schedule filtering, messages,
administrator mutations, and GPS propagation. Capture API and database timing
independently. Start with the heaviest realistic route request and compare
before/after on the same fixture. Do not use production traffic to benchmark.

## Candidate lab sample

Five fresh Chromium 156 desktop-browser contexts with a 390 × 844 viewport
loaded the localhost production build on the same cloud host, with no network
or CPU throttling. All returned 200. LCP observations were 316, 208, 156, 188,
and 228 ms (median 208 ms); the sum of observed non-input layout shifts was 0
in each short capture. The loaded JavaScript was the theme initializer and
app entry only; neither the map nor realtime chunk loaded. This is a
controlled comparison baseline, not p75 field performance. No interaction was
measured for INP, and capture ended 850 ms after the load event.
