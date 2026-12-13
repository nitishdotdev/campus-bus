<p align="center">
  <img src="client/public/brand/campusbus-logo.svg" alt="CampusBus" width="120">
</p>

<h1 align="center">CampusBus</h1>

<p align="center">
  <strong>Track your campus bus. Know when it arrives.</strong><br>
  Live GPS bus tracking, estimated arrival times and transport management for colleges.
</p>

<p align="center">
  <a href="https://mycampusbus.vercel.app"><strong>Try the live site →</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/DEVELOPMENT.md">Run it locally</a>
  &nbsp;·&nbsp;
  <a href="TEST_REPORT.md">Verification</a>
  &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute</a>
  &nbsp;·&nbsp;
  <a href="SUPPORT.md">Get help</a>
</p>

<p align="center">
  <a href="https://github.com/nitishdotdev/campus-bus/actions/workflows/ci.yml"><img src="https://github.com/nitishdotdev/campus-bus/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
</p>

<p align="center">
  <img src="docs/branding/screenshots/desktop-home-after.webp" alt="CampusBus landing page on desktop, showing a live bus tracking demo with a fictional bus, next stop and ETA" width="900">
</p>

## Why CampusBus exists

Students wait at stops without knowing whether their bus is on its way, delayed or already gone. Transport teams juggle drivers, vehicles, routes and service notices across several colleges. CampusBus puts both sides on one live map.

## What it does

- **Live bus tracking.** Drivers share GPS during an active trip. Students and administrators see the last accepted position, with a clear freshness state.
- **Estimated arrival times.** Each student sees the next stop and an ETA computed from the bus's route progress.
- **Multi-college transport.** Each college has its own buses, drivers, routes and announcements. Data is isolated by college.
- **Role-based dashboards.**
  - *Students* track buses, check schedules and read announcements.
  - *Drivers* start and end trips, and see their assignment and route.
  - *College administrators* manage their fleet, routes and service updates, with a live fleet view.
  - *Platform administrators* onboard and manage colleges.

A bus without an accepted GPS fix is shown as "location unknown". CampusBus never places a bus at a guessed or default position.

## Technology

| Layer | Stack |
|---|---|
| Frontend | React 19, React Router 7, Vite 7, Leaflet with OpenStreetMap tiles |
| Backend | Node.js 22, Express 5, Socket.IO 4.8 |
| Data | PostgreSQL 16, plain SQL migrations |
| Shared code | TypeScript domain rules for freshness, geofencing and telemetry, used by client and server |
| Testing | Vitest and fast-check, real-PostgreSQL integration tests, Playwright with axe |

Production runs on Vercel (web app and same-origin API proxy), Render (API and realtime sockets) and Neon (PostgreSQL over verified TLS).

```mermaid
flowchart LR
  Driver[Driver's phone<br>GPS during a trip] -->|validated samples| API[API on Render]
  API --> DB[(PostgreSQL on Neon)]
  API -->|bus:update| WS[Socket.IO]
  WS --> Student[Student map]
  WS --> Admin[Fleet view]
  Web[Web app on Vercel] -->|same-origin HTTP| API
```

## Get started

Full setup, demo accounts and troubleshooting are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The short version:

```bash
git clone https://github.com/nitishdotdev/campus-bus.git
cd campus-bus
npm install
cp .env.example .env     # then edit the placeholder values
npm run db:up            # local PostgreSQL via Docker, optional
npm run db:migrate
npm run dev              # web on http://localhost:5173, API on :4000
```

Requirements: Node.js 22 LTS and PostgreSQL 16. The repository uses npm workspaces.

## Documentation

| If you need to… | Read |
|---|---|
| Understand the product | [Product requirements](docs/PRD.md) |
| Run, test or troubleshoot locally | [Local development](docs/DEVELOPMENT.md) |
| Understand the architecture | [Architecture decisions](docs/ARCHITECTURE.md), [API reference](docs/API.md) |
| Deploy or roll back | [Deployment](docs/DEPLOYMENT.md), [Operations runbook](docs/OPERATIONS_RUNBOOK.md) |
| Back up or restore data | [Backup and restore](docs/BACKUP_AND_RESTORE.md) |
| Review security | [Security policy](SECURITY.md), [Security audit](docs/SECURITY_AUDIT.md) |
| Check what has been verified | [Test report](TEST_REPORT.md) |
| Browse everything | [Documentation index](docs/README.md) |

## Status and limits

- Automated checks run in CI. Results, skipped gates and the evidence behind them are in [TEST_REPORT.md](TEST_REPORT.md).
- Physical-device GPS testing has **not** been completed. GPS-dependent production readiness is therefore **not verified**. The procedure is in [GPS_REAL_DEVICE_TEST.md](docs/GPS_REAL_DEVICE_TEST.md).
- Routes and schedules in the demo data are invented and labelled UNVERIFIED.
- Background GPS tracking is not promised. Drivers keep the driver screen open during a trip.

## Contributing and security

- Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.
- Report security concerns through [SECURITY.md](SECURITY.md), never through a public issue.
- Get help with product, account or bug questions through [SUPPORT.md](SUPPORT.md).

## Maintainer

Maintained by [@nitishdotdev](https://github.com/nitishdotdev).

## Map data and third-party assets

The map shows "© OpenStreetMap contributors" through the Leaflet attribution control, as the OpenStreetMap tile policy requires. Keep that attribution visible in any fork or deployment. Fonts are self-hosted from `@fontsource-variable/inter` (SIL Open Font License). Map tiles are OpenStreetMap data (ODbL). No paid map API is used.

## License

No software license has been granted yet. The source code is publicly visible, but that does not make it open-source or grant permission to use, copy, modify or redistribute it. Ask the maintainer before reuse.
