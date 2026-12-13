# Security policy

## Reporting a vulnerability

Report security problems privately. Do not open a public issue or pull request for them.

- **Preferred:** [Report a vulnerability privately](https://github.com/nitishdotdev/campus-bus/security/advisories/new) on GitHub. This is available once the repository owner enables private vulnerability reporting.
- **Otherwise:** use the [published support channel](https://mycampusbus.vercel.app/contact) and ask for a private route before you send details.

Include:

- the affected feature or page, and the revision if you know it;
- the impact you expect, in plain terms;
- steps to reproduce, using synthetic or sanitized data only.

Do not send passwords, session tokens, MFA or recovery codes, actual student or driver records, or precise bus locations. If more detail is needed, agree on a safe private channel first.

## Scope

In scope: the CampusBus web app, API, realtime connections and deployment configuration in this repository.

Out of scope: third-party services such as OpenStreetMap, Vercel, Render and Neon, except where CampusBus misuses them. Social engineering, physical attacks on campus infrastructure, and denial-of-service testing are also out of scope.

## Ground rules for testing

- Use only systems and accounts you are authorized to test.
- Prefer a local copy or an isolated environment with synthetic data.
- Do not disrupt live trips, probe real user data, or change production infrastructure to demonstrate a concern.

## Supported versions

Until CampusBus publishes its first official versioned release, only the current `main` branch receives security fixes. After that release, this section will list the supported versions.

## How the maintainer responds

The maintainer triages containment, scope and recovery, then records the fix and its evidence without publishing secrets or personal information. No response time or bounty is promised.

Engineering and operational controls are described in the [Security Audit](docs/SECURITY_AUDIT.md), the [Deployment guide](docs/DEPLOYMENT.md) and the [Operations Runbook](docs/OPERATIONS_RUNBOOK.md).
