# CampusBus documentation

Start with the [project README](../README.md) for setup and the [contributor guide](../CONTRIBUTING.md) for pull requests. Coding agents should read [AGENTS.md](../AGENTS.md), the authoritative guide, before making changes.

| If you need to… | Start here |
| --- | --- |
| Understand the product and code boundaries | [Requirements](PRD.md), [architecture decisions](ARCHITECTURE.md), [state and ownership map](STATE_MACHINES.md), [API reference](API.md) |
| Work on dashboards | [Student](STUDENT_DASHBOARD.md), [Driver](DRIVER_DASHBOARD.md), [College Admin](ADMIN_DASHBOARD.md), [Super Admin handoff](SUPER_ADMIN_HANDOFF.md) |
| Set up, test or troubleshoot locally | [Local development](DEVELOPMENT.md), [contributor guide](../CONTRIBUTING.md) |
| Work on transport operations | [Fleet setup](FLEET_SETUP.md), [route builder](ROUTE_BUILDER.md), [routing and geocoding providers](ROUTE_PROVIDERS.md), [student enrollment](STUDENT_ENROLLMENT.md) |
| Qualify a release | [Release acceptance gates](RELEASE_ACCEPTANCE.md), [test report](../TEST_REPORT.md), [physical GPS test](GPS_REAL_DEVICE_TEST.md), [field test checklist](FIELD_TEST.md) |
| Deploy, troubleshoot, or recover | [Deployment and rollback](DEPLOYMENT.md), [operations runbook](OPERATIONS_RUNBOOK.md), [database backup and restore](BACKUP_AND_RESTORE.md) |
| Review privacy or report a vulnerability | [Trust architecture](TRUST_ARCHITECTURE.md), [browser privacy](BROWSER_PRIVACY.md), [security reporting](../SECURITY.md) |

The repository has three application workspaces: `client/` (React UI and browser tests), `server/` (HTTP API, Socket.IO and database migrations), and `shared/` (domain contracts and shared logic). See [architecture decisions](ARCHITECTURE.md) for the authoritative implementation of the telemetry-to-dashboard flow.

Older audits, dated handoffs and PR-specific checklists are historical evidence. Dated handoffs are collected in the [archive](archive/README.md). Retain their original context, but use the latest deployed revision and exact-commit checks for a new release decision.
