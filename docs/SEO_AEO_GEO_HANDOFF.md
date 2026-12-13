# SEO, AEO and GEO pre-launch handoff

This document lets any engineering agent or person resume the search-discoverability work without the original conversation. Keep it current at each milestone. Never store credentials, tokens or production secrets here.

## Objective

Make CampusBus discoverable, crawlable, indexable, accurately described and citable across traditional search (Google, Bing, DuckDuckGo) and answer or generative engines (Google AI Overviews and AI Mode, ChatGPT Search, Perplexity, Gemini, Copilot, Claude-powered search), without breaking authentication, GPS tracking, realtime connections, geocoding, route management, scheduling, chat or tenant isolation.

Constraints from the brief:

- Preserve the existing neubrutalist visual identity and Jellykit tokens.
- Reuse existing SEO code. Do not create a parallel system.
- Do not fabricate ratings, testimonials, pricing, customer counts, college partnerships, awards, addresses, search volumes or social profiles.
- Do not expose private routes, student or driver data, live GPS, bus chat, tokens or admin interfaces to crawlers.
- Do not merge or deploy without owner authorization.

## Repository and branch

- Repository: `nitishdotdev/campus-bus`
- Base: `main` at `c3e551e12f8a665e782b12082b39ff849f1438e8` (audited)
- Working branch: `feat/seo-aeo-geo-launch`
- Pull request: not yet opened. The brief asks for a draft PR titled "feat: comprehensive SEO, AEO and GEO pre-launch optimization".

## Milestone 1: audit (this commit)

Status: audit complete. No product behaviour changed.

Findings from the preliminary read of `main`:

- **Existing SEO code to reuse, not duplicate:** `client/public/robots.txt`, `client/src/lib/publicMetadata.ts`, `server/src/lib/entry.ts`, `client/vercel.json`, `client/vite.config.ts`, and the tests `server/test/seo.test.ts` and `server/test/canonical-domain.test.ts`. The public Playwright spec is `client/e2e/public-pages.spec.ts`.
- **Rendering:** the client is a Vite React 19 single-page app with React Router 7. Public HTML is therefore empty until JavaScript runs. Prerendering or static generation of public routes is required for the spec's raw-HTML goals. Prerender only public routes and keep authenticated routes client-only.
- **Public routes present:** `/`, `/about`, `/how-it-works`, `/faq`, `/contact`, `/privacy`, `/terms`, `/code-of-conduct`, plus sign-in and sign-up. The brief's proposed routes `/features`, `/for-students`, `/for-drivers`, `/for-colleges`, `/college-transport-management` and `/live-bus-tracking` do not exist. Add them only where they have distinct, accurate content.
- **Product scope to verify before any claim:** `README.md` describes a single campus, RKGIT in Ghaziabad. The brief's multi-college FAQ and GEO claims must be checked against the implementation. Tenant-isolation tests exist (`server/test/tenant-isolation.test.ts`), but the multi-college capability is not yet verified.
- **Deployment:** Vercel serves the built client and proxies same-origin HTTP. Render serves the API and direct Socket.IO. Neon is the database.
- **Agent rules:** `CLAUDE.md` and `AGENTS.md` set invariants, including authorization on every path, server-side truth, no mass assignment, and tenant isolation. The SEO work must respect them. Never push, deploy or touch external services without an explicit instruction in the current session.
- **Existing CI:** `.github/workflows/` contains `ci.yml`, `acceptance.yml`, `production.yml`, `admin-recovery.yml` and `provision-platform-owner.yml`. The SEO regression checks should extend `ci.yml`.

## Pending (not started)

- Baseline Lighthouse, accessibility and technical SEO measurements.
- Keyword and competitor research (no fabricated volumes or difficulty scores).
- Technical SEO architecture: a single source of truth for public routes, canonical domain and metadata.
- Prerendering of public routes.
- Public page content and the dedicated FAQ.
- JSON-LD generation.
- Crawler policies: `robots.txt` with separate search, AI-search, user-retrieval and training policies.
- Sitemap, `llms.txt` (optional), IndexNow (dry run first), security.txt if verified contact details exist.
- Automated SEO regression tests in CI.
- `docs/SEARCH_DISCOVERABILITY.md` and the final engineering report.

## Decisions requiring owner approval

- Whether multi-college language may appear on public pages, given the single-campus README.
- Whether to enable IndexNow submissions in production.
- Whether to enable Google Analytics 4 or use a privacy-respecting alternative.
- Whether to allow training crawlers (default: restricted).
- Whether to open the draft PR now or after the baseline measurements.

## Commands

Commands are taken from `CLAUDE.md`. Run them from the repository root after `npm install`:

- Lint: `npm run lint`
- Typecheck: `npm run typecheck`
- Tests: `npm test`
- Browser end-to-end: `npm run test:e2e`
- Build: `npm run build`

No SEO-specific command exists yet.

## Latest test results

Not run in this milestone. Audit only.

## Next recommended action

Establish baselines: run the existing lint, typecheck, unit and build commands on `main`, record results in this file, then start the technical SEO architecture (single source of truth for public routes and canonical domain) in a separate commit.
