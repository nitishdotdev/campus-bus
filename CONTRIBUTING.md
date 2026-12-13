# Contributing to CampusBus

Thank you for helping. CampusBus carries real transport data for real colleges, so changes go through a deliberate, reviewable path.

Before you start, read the [README](README.md), the [documentation index](docs/README.md), [AGENTS.md](AGENTS.md) (the authoritative rules, invariants and commands) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development prerequisites

- Node.js 22 LTS (see `.nvmrc`) and npm 11 or later for dependency changes (ADR-020).
- PostgreSQL 16, locally or through `npm run db:up` with Docker.
- Chromium, only if you run the browser tests.

## Local setup

Follow [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Use a disposable PostgreSQL database and synthetic users, routes and locations. Never point a development build at a production URL, and never commit real credentials, `.env` files or real student or driver data.

## Branches

Branch from the current `main` (or from the PR your change depends on; never from a temporary integration branch for a release). Use a prefix that says what the branch is for:

| Prefix | Use for |
| --- | --- |
| `feat/` | New behaviour |
| `fix/` | Corrections to existing behaviour |
| `chore/` | Maintenance, repository organization, dependencies |
| `docs/` | Documentation only |
| `diag/` or `diagnostics/` | Investigation branches that are not meant to merge as-is |

Keep the branch name short and descriptive, for example `fix/route-stop-order`.

## Commits

- Write a short imperative subject that says what the commit does, for example "Reject duplicate telemetry sequence numbers".
- Keep each commit to one logical change that a reviewer can read on its own.
- Do not add tool attribution trailers or rewrite commits that others have already pulled.

## Coding standards

- TypeScript strict mode. Validate all input with Zod at the route boundary.
- Parameterised SQL only. No string-built queries.
- Authorization is checked on the server for every route and socket subscription.
- Keep the UI on the shared tokens and components described in [DESIGN.md](DESIGN.md).
- Do not add a dependency without checking `npm audit` first.

## Testing requirements

- Add a regression test for every fixed bug.
- Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. Run `npm run test:e2e` for changes that touch a user journey.
- Run the full CI matrix for changes that cross roles, migrations, tracking or authorization.
- Report the actual counts in the pull request. Do not report a check as passed unless you ran it.

## Pull requests

1. Open a **draft** pull request. Fill in the template: the expected behaviour, the exact revision you tested, the verification you ran, rollout implications, and known limitations.
2. Keep separately approved production changes out of the draft.
3. Do not merge a pull request that is still failing required checks or that changes the database schema without a documented migration and recovery plan.

Maintainers review drafts when they are marked ready. Feedback may ask for smaller commits, tests or documentation before merge.

## Issue reporting

Use the issue forms on the [new issue page](https://github.com/nitishdotdev/campus-bus/issues/new/choose). Include the affected dashboard, the expected and actual behaviour, reproduction steps, and your browser and operating system. Never include passwords, session tokens, personal student data or precise GPS coordinates.

## Security considerations

- Report vulnerabilities through [SECURITY.md](SECURITY.md), never through a public issue or pull request.
- Do not test against production systems, real user accounts or real bus data.
- Do not add public admin or driver signup, hard-coded credentials, or any endpoint that resets an administrator account. These are fixed rules in [AGENTS.md](AGENTS.md).

## Review process

1. Automated checks must pass.
2. A maintainer reviews the change against the invariants in [AGENTS.md](AGENTS.md).
3. Changes that touch production configuration, migrations or release steps follow the [release acceptance gates](docs/RELEASE_ACCEPTANCE.md) and the [operations runbook](docs/OPERATIONS_RUNBOOK.md).

Older PR-specific checklists are historical evidence. For a new release decision, use the exact candidate revision and the gates above.

## Licensing

No software license has been granted to contributors or the public yet, and the terms for accepting contributions have not been set. Opening a pull request does not grant any reuse rights to CampusBus. Do not describe CampusBus as open-source software.
