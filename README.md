<p align="center">
  <img src="client/public/brand/campusbus-logo.svg" alt="" width="104">
</p>

<h1 align="center">CampusBus</h1>

<p align="center">
  <strong>Track your campus bus. Know when it arrives.</strong>
</p>

<p align="center">
  Live GPS tracking, estimated arrival times and transport management for colleges, in one web app for students, drivers and administrators.
</p>

<p align="center">
  <a href="https://mycampusbus.vercel.app"><img src="https://img.shields.io/badge/live_site-mycampusbus.vercel.app-ffcf16?style=for-the-badge&labelColor=20201f&logoColor=ffcf16" alt="Live site: mycampusbus.vercel.app"></a>
  <a href="https://github.com/nitishdotdev/campus-bus/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/nitishdotdev/campus-bus/ci.yml?style=for-the-badge&label=CI&labelColor=20201f" alt="CI status"></a>
  <a href="https://github.com/sponsors/nitishdotdev"><img src="https://img.shields.io/badge/Sponsor-nitishdotdev-ea4aaa?style=for-the-badge&labelColor=20201f&logo=githubsponsors&logoColor=ea4aaa" alt="Sponsor on GitHub"></a>
</p>

<p align="center">
  <a href="https://mycampusbus.vercel.app"><strong>Try the live site</strong></a> ·
  <a href="docs/DEVELOPMENT.md">Run it locally</a> ·
  <a href="TEST_REPORT.md">Verification</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="SUPPORT.md">Get help</a>
</p>

<table>
  <tr>
    <td width="68%" align="center">
      <img src="docs/branding/screenshots/demo-admin-desktop.webp" alt="Desktop administrator demo with a simulated fleet map and dispatch roster" width="100%">
    </td>
    <td width="32%" align="center">
      <img src="docs/branding/screenshots/demo-student-mobile.webp" alt="Mobile student demo showing Campus Express and the estimated arrival at Raj Bagh Metro" width="100%">
    </td>
  </tr>
  <tr>
    <td align="center"><sub>Administrator fleet overview (simulated data).</sub></td>
    <td align="center"><sub>Student route and ETA (simulated data).</sub></td>
  </tr>
</table>

## Why it exists

Students wait at stops without knowing whether their bus is on its way, delayed or gone. Transport teams juggle drivers, vehicles, routes and service notices. CampusBus puts both on one live map, for every college it serves.

## Features

| Role | What they get |
|---|---|
| **Students** | Join through public college signup or a private invitation. Track a bus, see the next stop and estimated arrival when available, and check schedules and announcements. |
| **Drivers** | Start and end a trip. GPS is shared only during that trip. The driver sees their assignment and route. |
| **College administrators** | Fleet and route management, a live fleet view, and service updates for their own college. |
| **Platform administrators** | Onboard and manage colleges. Platform access requires MFA. |

- **Honest positions.** A bus without an accepted GPS fix shows as *location unknown*. CampusBus never places a bus at a guessed or default point.
- **Clear freshness.** Each position shows whether it is live, weak, last known or offline.
- **Multi-college by design.** Each college's buses, drivers, routes and announcements are kept separate.
- **Installable.** The web app is a progressive web app with an offline fallback.

## How it works

```mermaid
flowchart LR
  Driver[Driver's phone<br>GPS during a trip] -->|validated samples| API[API on Render]
  API --> DB[(PostgreSQL on Neon)]
  API -->|bus:update| WS[Socket.IO]
  WS --> Student[Student map]
  WS --> Admin[Fleet view]
  Web[Web app on Vercel] -->|same-origin HTTP| API
```

The server validates every GPS sample and decides the bus's position. Clients never write position data directly. Each update carries a version, so an older message cannot overwrite newer state.

**Stack:** React 19, Vite 7 and Leaflet on the front end; Node.js 22, Express 5 and Socket.IO 4.8 on the back end; PostgreSQL 16 with plain SQL migrations; TypeScript throughout, with domain rules shared by client and server.

## Get started

```bash
git clone https://github.com/nitishdotdev/campus-bus.git
cd campus-bus
npm install
cp .env.example .env     # then edit the placeholder values
npm run db:up            # local PostgreSQL via Docker, optional
npm run db:migrate
npm run dev              # web on http://localhost:5173, API on :4000
```

Requirements: Node.js 22 LTS and PostgreSQL 16. Demo accounts, the bootstrap command, GPS testing notes and troubleshooting are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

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

## Status

- Automated checks run in CI. Results, skipped gates and their evidence are in [TEST_REPORT.md](TEST_REPORT.md).
- **Physical-device GPS testing has not been completed.** GPS-dependent production readiness is therefore **not verified**. The procedure is in [GPS_REAL_DEVICE_TEST.md](docs/GPS_REAL_DEVICE_TEST.md).
- The [public demos](https://mycampusbus.vercel.app/demo) simulate trips and schedules on [real roads near Ghaziabad](docs/DEMO_MAP.md). They do not show a live service. The separate local development seed labels its placeholder routes UNVERIFIED.
- Background GPS tracking is not promised. Drivers keep the driver screen open during a trip.

## Contributing, support and security

- [Contributing](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
- [Support](SUPPORT.md) for account, bus, bug and feature questions.
- [Security policy](SECURITY.md). Report vulnerabilities privately, never in a public issue.

## Maintainer

Maintained by [@nitishdotdev](https://github.com/nitishdotdev).

## Support CampusBus

If CampusBus is useful to you, consider [sponsoring its maintainer on GitHub](https://github.com/sponsors/nitishdotdev). Sponsorship helps support infrastructure, testing, maintenance, and improvements to the project. Sponsorship is entirely optional and does not change the software's license or access terms.

## Map data and third-party assets

The map shows "© OpenStreetMap contributors" through the Leaflet attribution control, as the OpenStreetMap tile policy requires. Keep that attribution visible in any fork or deployment. Fonts are self-hosted from `@fontsource-variable/inter` (SIL Open Font License). Map tiles are OpenStreetMap data (ODbL). No paid map API is used.

## License

No software license has been granted. The source code is publicly visible, but that does not make it open-source or grant any right to use, copy, modify or redistribute it. Ask the maintainer before reuse.
