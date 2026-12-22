# Backend Memory, Runtime Architecture, and Go-Native Feasibility

Date: 2026-12-22  
Candidate: `release/campusbus-prod-readiness` (based on PR #92 `1da19bb` / PR #91 `1f80998` / `main` `2e81f44`)

## 1. Memory Acceptance Target vs Measured Reality

- **Acceptance target:** aggregate backend memory **≤ 400 MiB**.
- **Historical figure cited:** ~1,067.67 MiB across 13 processes (~82.1 MiB/process average).
  - **Provenance note:** a repository-wide and git-history search found no committed benchmark script or log producing `1,067.67 MiB / 13 processes`. In production (`render.yaml` and `server/src/index.ts`), CampusBus runs as **one** Node.js 22 process (`node server/dist/index.js`) with in-process hourly retention (`setInterval`), Socket.IO, Express 5, and one dedicated `LISTEN` client. `13 × ~82 MiB` closely matches a multi-process local development or test fleet rather than the single-process production API topology.

### Measured Production Build (`node server/dist/index.js`, Node v22.23.5, PostgreSQL 16.16)

Measured on Linux x86_64 via `/proc/<pid>/status` (`VmRSS`, `VmHWM`, `Threads`) and `/proc/<pid>/smaps_rollup` (`Pss`), with `NODE_ENV=development`, `SERVE_CLIENT=false`, `DATABASE_POOL_MAX=10`, against a migrated and seeded disposable PostgreSQL 16 database:

| Phase | Process count | RSS (MiB) | PSS (MiB) | HWM (MiB) | Threads | PG connections | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Startup to `/api/ready` (651 ms) / Idle | 1 | **82.99** | 63.56 | 92.71 | 11 | 3 | **PASS** (≤ 400 MiB) |
| Normal load (12 WS + 100 concurrent REST) | 1 | **148.65** | 129.01 | 148.65 | 11 | 12 | **PASS** (≤ 400 MiB) |
| Peak load (25 WS + 300 concurrent REST) | 1 | **167.34** | 147.62 | 167.34 | 11 | 12 | **PASS** (300/300 HTTP 200 in 1,023 ms) |
| After WS disconnect + 1.5 s settle | 1 | **167.50** | 147.77 | 167.50 | 11 | — | Expected V8 heap retention until GC pressure |

- **Connection breakdown at peak:** `10` pooled connections (`DATABASE_POOL_MAX=10`, 10 idle post-burst) + `1` dedicated `campusbus-revocations` `LISTEN` client + `1` external measurement connection = **12** (`11` owned by the API process).
- **Render headroom:** peak RSS (`167.34 MiB`) is **2.39× below** the 400 MiB acceptance target and **3.06× below** Render's 512 MiB Free/Starter RAM ceiling (note: Render Free still sleeps on idle, causing cold-start 502/timeouts observed during live probes).
- **Test boundary note:** the memory benchmark ran on loopback PostgreSQL 16 with TLS disabled and did not include an active telemetry stream (the seeded driver assignment was unacknowledged at script start) or multi-hour soak testing. A sustained production/staging soak test over 24 h remains recommended to rule out slow heap growth.

### Process Consolidation & Runtime Overhead Findings

- **Single process is already optimal** for CampusBus's current topology: API, Socket.IO, hourly retention, and optional founder-report/search timers all run in one event loop with zero IPC or broker overhead.
- **Database pool budgeting:** `DATABASE_POOL_MAX` is configurable (`2`–`50`, default `10`) with `idle_in_transaction_session_timeout = 15s`, `statement_timeout = 10s`, and sequential transaction queries on `/api/admin/{fleet,stats,reports}` and `/api/routes*` so a single report occupies **1** connection instead of **8**.
- **Remaining Node overhead:** V8 baseline (~64 MiB PSS / ~83 MiB RSS) and `socket.io` + `express` object churn under bursts (~84 MiB delta between idle and 300 concurrent requests).
- **Historical ETA cache bound:** `forecastCaches` in `server/src/services/live.ts` is bounded to **256 entries / 1 MiB** per scoped pool.

## 2. Go-Native Feasibility Assessment

An empirical minimal HTTP/JSON probe was built with the installed `go1.24.3 linux/amd64` toolchain (kept outside the repository):

| Metric | Node 22 full CampusBus API (`server/dist/index.js`) | Go 1.24.3 minimal HTTP/JSON probe |
| --- | ---: | ---: |
| Startup to `/api/ready` | 651 ms | 23 ms |
| Idle RSS | 82.99 MiB (63.56 MiB PSS) | 6.29 MiB (`6,440 kB`) |
| Threads | 11 | 6 |
| Scope | Express 5, Socket.IO 4.8, Zod, scrypt, TOTP, PG pool + LISTEN, retention, ETA engine | 2 JSON endpoints, no DB/WS/auth |

*Note: a full Go equivalent with `pgxpool`, WebSockets, TLS, scrypt/Argon2, TOTP, HTTP middleware, and rate limiting would typically consume ~20–45 MiB RSS rather than 6.29 MiB.*

### Architectural Verdict: **Do Not Rewrite to Go**

1. **No memory blocker exists** in single-process production: **167.34 MiB peak RSS** is well under the 400 MiB target and Render's 512 MiB limit at **₹0 additional cost**.
2. **Single-source-of-truth domain rules:** `@campusbus/shared` (`geo`, `tracking`, `stops`, `telemetry`, `time`, `liveView`, `domain`) is compiled once and shared directly by both server and React client. Rewriting auth, gateway, or telemetry workers in Go would duplicate invariants (geofence dwell, plausibility, freshness, version merge) across two languages and increase drift risk.
3. **Security & parity surface:** Express 5, Socket.IO 4.8 ticketed protocol compatibility with `socket.io-client`, CSRF/Origin enforcement, `passwordChangeGate`, MFA TOTP/recovery, and `LISTEN/NOTIFY` revocation have 574+ server tests and 244×3 E2E tests. Re-implementing them in Go yields no functional or cost win today.
4. **Re-evaluation triggers (when a Go worker/service becomes justified):**
   - Sustained single-process RSS exceeding **350 MiB** under real traffic (after V8 profiling).
   - Concurrent WebSocket subscribers exceeding **~1,000** per instance or active GPS ingestion exceeding **~500 fixes/s** requiring horizontal fan-out.
   - Multi-region or multi-service SLA requirements that already justify leaving ₹0 single-instance hosting.

## 3. Database Isolation & Identity Architecture Status

### Role Separation Status

| Role tier | Target capability | Current state in repository / Neon |
| --- | --- | --- |
| Migration Owner | Privileged DDL & migrations only (`migrate.ts`) | **Schema-compatible**, not yet provisioned as a separate Neon role in this repo. |
| Tenant Runtime | Restricted `campus_tenant.*` CRUD + `EXECUTE` on projection functions; **zero** `public.*` grants or DDL | **Verified at DB layer** in `server/test/release-hardening.test.ts` after migration `042` made `live_bus_projection_cached` and `_v2` `SECURITY DEFINER` with strict non-null `campus_tenant.college_id()` guards. Production API still uses one `DATABASE_URL` credential. |
| Platform Runtime | Restricted cross-college Super Admin operations | **Not yet separated** into its own `DATABASE_URL` pool/role; scoped in app middleware via `requirePlatform()` + `requireRecentAuth()` + separate `scope = 'platform'` sessions. |

### Global Identity & Campus Membership Transitions Status

- **Current schema:** `public.users` stores a single `college_id BIGINT NOT NULL REFERENCES colleges(id)` with a global `UNIQUE (email)` constraint.
- **Not yet implemented:** there is no `identities` / `campus_memberships` join table or atomic college-transfer endpoint preserving historical records under the original institution while issuing a fresh destination membership. Implementing that requires an additive, multi-release schema migration (dual-write + backfill + FK/view cutover) and product approval for email uniqueness semantics and cross-campus sign-in selection. It is explicitly tracked as **INCOMPLETE / BLOCKED for multi-campus transfers** in `docs/RELEASE_ACCEPTANCE.md`.
