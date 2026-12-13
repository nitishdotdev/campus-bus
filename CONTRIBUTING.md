# Contributing to CampusBus

1. Read the [README](README.md), [documentation index](docs/README.md) and [Code of Conduct](CODE_OF_CONDUCT.md).
2. Work on a feature branch and confirm the current PR dependency before picking a base. Never target a temporary integration branch for release.
3. Follow the README setup with a disposable PostgreSQL database and synthetic users, routes and locations. Never use a production URL or commit real credentials.
4. Add regression tests for the changed workflow. Run lint, typecheck, build and affected unit/integration and browser tests. Run the full CI matrix for changes crossing roles, migrations, tracking, or authorization.
5. Open a draft PR with the expected behavior, exact tested revision, verification results, rollout implications and known limitations. Keep separately approved production changes out of the draft.
6. Report security findings using [SECURITY.md](SECURITY.md), never through a public issue.

Before requesting release, use the [release acceptance gates](docs/RELEASE_ACCEPTANCE.md) for the exact candidate revision and consult the [operations runbook](docs/OPERATIONS_RUNBOOK.md) for deployment and recovery. Older PR-specific checklists are historical evidence.
