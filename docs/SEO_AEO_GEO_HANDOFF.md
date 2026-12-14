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

## Milestone 1: audit

Commit `fb4e616`. Audit complete. No product behaviour changed.

Findings from the preliminary read of `main`:

- **Existing SEO code, reused and extended:** `client/src/lib/publicSite.ts` (page registry, FAQ, product description), `client/src/lib/publicMetadata.ts` (head metadata and structured data), `client/vite.config.ts` (build-time pages, sitemap, robots, llms.txt), `client/vercel.json` (rewrites and headers), `server/src/app.ts` (runtime sitemap and robots), and the tests `server/test/seo.test.ts` and `server/test/canonical-domain.test.ts`.
- **Rendering:** the client is a Vite React 19 single-page app. Public pages get build-time head metadata but their body content is still rendered by JavaScript. See limitations.
- **Product scope:** the code has college-scoped migrations, college lifecycle, platform administrators and tenant-isolation tests, so the multi-college statements in the FAQ are grounded in the code. `README.md` still describes a single campus; reconcile that wording before launch.
- **Deployment:** Vercel serves the built client and proxies same-origin HTTP. Render serves the API and direct Socket.IO. Neon is the database.
- **Agent rules:** `CLAUDE.md` sets invariants. The SEO work does not touch authorization, telemetry, sessions or tenancy.
- **Existing CI:** `.github/workflows/ci.yml` is the place to add the SEO audit (not yet done).

## Milestone 2: implementation (this commit)

Status: implemented but not run. Lint, typecheck, unit, integration, E2E, build and audit have **not** been executed for this commit. Verification is deferred to the repository owner.

Implemented:

- **Single source of truth:** all public routes, titles, descriptions and the canonical origin live in `client/src/lib/publicSite.ts`. The build, the server, the runtime head component and the sitemap read from it.
- **New public pages**, each with distinct content and metadata:
  - `/features`, `/for-students`, `/for-drivers`, `/for-colleges`, `/live-bus-tracking`
  - The brief's `/college-transport-management` was consolidated into `/for-colleges`.
- **FAQ:** the seven existing questions are kept. The brief's missing questions are added, and every answer is checked against the code (freshness labels and thresholds, ETA estimator, driver retry behaviour, tenancy, student location handling).
- **Structured data:** one connected `@graph` per page with stable `@id` values. The site graph (Organization, ImageObject logo, WebSite, SoftwareApplication) is emitted on `/`. Each page adds its page type (`WebPage`, `AboutPage`, `ContactPage` or `FAQPage`) and a `BreadcrumbList` on subpages. The FAQ JSON-LD is generated from the same array as the visible FAQ. No ratings, offers, addresses, founder profiles or social profiles are included.
- **Metadata:** canonical, description, Open Graph (including `og:locale` and `og:site_name`) and Twitter tags on every public page. JSON is escaped before it is placed in a script tag.
- **robots.txt:** generated at build time (`client/public/robots.txt` removed). The wildcard group disallows only `/api/` and `/socket.io/`. Search and answer crawlers and user-requested retrieval agents are allowed public pages. Training crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot, Applebot-Extended) are disallowed. Authenticated application shells are protected by `noindex` and server authorization, not by robots.txt.
- **sitemap.xml:** generated from the same page registry. The runtime server route serves only pages that were built. `lastmod` is omitted because the build has no reliable per-page change date.
- **llms.txt:** generated from the same product description and page list. It is optional and experimental. It contains only public facts and the public support email from the Contact page.
- **Rewrites:** `client/vercel.json` and the server's page list include the new slugs.
- **Audit command:** `npm run seo:audit` checks the built output (sitemap resolves, canonicals match, titles and descriptions unique, JSON-LD parses, robots does not block public pages, training crawlers disallowed, llms.txt present, app shell noindex). It has **not been run**.

Files changed in this milestone:

- `client/src/lib/publicSite.ts`
- `client/src/lib/publicMetadata.ts`
- `client/vite.config.ts`
- `client/vercel.json`
- `client/src/App.tsx`
- `client/src/pages/PublicPages.tsx` (exported `PageHeader` only)
- `client/src/pages/ProductPages.tsx` (new)
- `client/public/robots.txt` (deleted; now generated)
- `server/src/app.ts`
- `scripts/seo-audit.mjs` (new)
- `package.json` (`seo:audit` script)
- `CLAUDE.md` (SEO rules)
- `docs/SEO_AEO_GEO_HANDOFF.md`

## Known limitations and owner actions

- **Prerendering is partial.** Head metadata and structured data are in the static HTML of each public page. Body content is still rendered by JavaScript. Full static prerendering of public bodies needs a build step and a hydration review, which was not verified in this pass.
- **Verify the `X-Robots-Tag` rule on production.** `client/vercel.json` sends `X-Robots-Tag: noindex` for requests matching direct `.html` paths. The public pages are reached through rewrites to `*.html`. Confirm on a production deployment that the public pages do not return `noindex`. If they do, correct the rule before launch.
- **IndexNow is not implemented.** The brief asks for a generated verification key, but section 16 forbids inventing verification tokens, so the key and submission workflow are owner actions. No submission is performed.
- **security.txt is not added.** No verified security contact was found beyond a personal email address.
- **Crawler tokens are unverified.** The crawler names come from the brief and were not re-checked against each vendor's documentation in this pass.
- **Keyword research is not done.** No search volumes or difficulty scores were fabricated, and none were collected.
- **Analytics and search-console verification are owner actions.** No tokens or IDs were added.
- **Preview deployments are not blocked from indexing by this change.** Preview hosts need a `noindex` policy decided by the owner.
- **README wording.** `README.md` describes a single campus. Align it with the multi-college statements before launch.
- **Lighthouse and accessibility baselines were not measured.**
- **CI:** `npm run seo:audit` runs in `.github/workflows/ci.yml` after the Vercel production build. The step has not been run.
- **Baselines not recorded.** Lighthouse, accessibility and Core Web Vitals baselines need a live run and are deferred to the owner.
- **Keyword research not performed.** The mapping below uses the brief's own keyword lists. No external search data was collected, so no volumes or difficulty scores exist.
- **Prerendering of public bodies not done.** See the first limitation above.

## Keyword-to-page mapping

Source: the keyword clusters listed in the brief. Nothing here is a measured search volume.

| Page | Brief keywords and questions it targets |
|---|---|
| `/` | College bus tracking system, campus bus tracking, real-time college bus tracking, GPS bus tracking for colleges |
| `/features` | College transport management system, campus transportation software, college fleet management software, college transport automation |
| `/live-bus-tracking` | College bus live location, college bus arrival time, "How does GPS tracking work for college buses?" |
| `/for-students` | Student bus tracking app, college bus tracking app, campus shuttle tracking, "How can I track my college bus live?", "How can students check their college bus arrival time?" |
| `/for-drivers` | "How can drivers share their live bus location?" |
| `/for-colleges` | College transport management system, university transportation management system, student transportation management, college bus route management, "How can colleges manage their bus fleets?", "Can multiple colleges use one bus tracking platform?" |
| `/faq` | "How does a college bus tracking system work?", "What is the best way to manage college transportation?". Not covered: "How can colleges reduce bus waiting times?" (no supported answer yet, so no page addresses it) |

## Decisions requiring owner approval

- Whether to enable IndexNow submissions in production, and where the key file should live.
- Whether to enable Google Analytics 4 or use a privacy-respecting alternative.
- Whether to allow training crawlers (default: disallowed).
- Whether preview deployments should be marked `noindex`.
- Whether to open the draft PR now or after the baselines are recorded.

## Commands

Run from the repository root after `npm install`:

- Build: `npm run build`
- SEO audit on the built client: `npm run seo:audit`
- Lint: `npm run lint`
- Typecheck: `npm run typecheck`
- Tests: `npm test`
- Browser end-to-end: `npm run test:e2e`

## Latest test results

None for milestone 2. Milestone 1 made no code changes.

## Next recommended action

1. Owner: run `npm run build && npm run seo:audit`, then the full lint, typecheck and test suite, and fix anything they report.
2. Owner: verify the `X-Robots-Tag` behaviour on the production public pages (see limitations).
3. Next engineering pass: prerender public page bodies, add the audit to CI, record baselines.

## Launch integration (PR #59)

This section supersedes the earlier implementation-only checkpoint and owner-action list. The original SEO commits remain in the branch, synchronized with the deployed multi-college release. The client now renders the same public React route tree into HTML at build time, then hydrates it in the browser. Authenticated dashboards still use the non-prerendered, non-indexable shell. There is no crawler-specific version of a page and no account data in generated HTML. The landing page retains the seven introductory FAQs; the dedicated FAQ expands that list and shares its exact question and answer strings with the FAQPage graph.

Preview builds add a persistent noindex/nofollow meta directive, disallow crawlers and omit the public sitemap, answer-engine summary and proof files. Vercel separately applies a noindex header on noncanonical hosts and to direct HTML aliases and private pages. Do not use robots.txt to enforce access: authentication and tenant authorization remain the boundary. See [Vercel response headers](https://vercel.com/docs/headers/response-headers#x-robots-tag).

### Actual query sample and page ownership

Qualitative December 2026 search-result review, not search-volume, ranking or competition estimates. Indian college apps such as [Buszo](https://play.google.com/store/apps/details?id=com.yourcollege.bustracking) and [YourBusMate](https://play.google.com/store/apps/details?id=com.ycce.busmate) show student demand for “track my college bus” phrasing; [CampusAlly's transport page](https://databus.co/campusally/features/transport/) shows transport teams searching for route, driver and fleet administration. These are market vocabulary examples, not affiliates. The pages link to each other using intent-specific anchor text. Avoid duplicating broad claims across every page.

| Page | Primary intent and sample conversational query |
|---|---|
| Home | Product identification: “what is CampusBus?” / “college bus tracking app” |
| /for-students | Student tasks: “how can I track my college bus live?” / “can I see the ETA for my college bus stop?” |
| /live-bus-tracking | GPS/ETA explanation: “why isn’t my bus showing live?” / “how does college bus GPS tracking work?” |
| /for-drivers | Driver workflow: “how can a college bus driver share GPS during a trip?” |
| /for-colleges | Institutional operations: “how do colleges manage buses, routes, stops and drivers?” / “can one platform serve multiple colleges?” |
| /how-it-works | End-to-end explanation: “how does a campus bus tracking system work?” |
| /faq | Specific questions about eligibility, unavailable ETA, location visibility, limits and onboarding |
| /contact | “how do I get CampusBus for my college?” or security and product support |

### Crawler policy and expectations

- [OpenAI](https://developers.openai.com/api/docs/bots) distinguishes answer search (OAI-SearchBot), training (GPTBot) and user-initiated fetches (ChatGPT-User). [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) likewise distinguishes Claude-SearchBot, ClaudeBot and Claude-User. [Perplexity](https://docs.perplexity.ai/guides/bots) documents PerplexityBot for search and Perplexity-User for requested retrieval. User-requested fetchers may not follow robots rules; no private data is protected by those rules.
- [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers): Googlebot can read public pages. Google-Extended is blocked because training is not authorized; the same control also affects some Gemini grounding, but not Google Search inclusion. [Applebot-Extended](https://support.apple.com/en-us/119829) is distinct from Apple search crawling. [Common Crawl](https://commoncrawl.org/ccbot) documents CCBot; opt out of its dataset collection independently.
- [Microsoft Bing](https://blogs.bing.com/search/2026/10/your-content-your-choice-clearer-preferences-for-training-and-grounding/): keep Bing search and grounding eligible and publish its documented AI-training opt-out separately (`__usage_ai-training`). Microsoft says it will begin honoring the preference on recrawl from February 1, 2027; it is not a current enforcement claim.
- The visible FAQ schema is for semantic parity, not a [Google FAQ rich-result claim](https://developers.google.com/search/updates). The optional llms.txt has no guaranteed ranking effect. Do not manufacture structured offers, ratings, company details or account verification tokens.

### IndexNow and security contact

The generated IndexNow key is a publicly hosted ownership proof, **not** an account credential or an Analytics, Search Console or Bing token. See [IndexNow protocol](https://www.indexnow.org/documentation). From the repository root, `npm run seo:indexnow -- /faq /features` is an offline dry run. To intentionally notify IndexNow for changed URLs after verifying production, run `npm run seo:indexnow -- --submit --revision=<full-live-sha> /faq /features`. This reads and checks the live homepage revision, live sitemap and root key file before the POST. HTTP 200 is receipt, HTTP 202 is pending key validation; neither proves indexing. No submission runs in CI or on preview.

The [approved security contact](../SECURITY.md) is used by `/.well-known/security.txt` per [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html). Review the reporting channel and refresh its expiry before June 13, 2027. No personal contact was newly inferred, and no bug bounty is implied.

### Verification and publication

Run `npm run build:web`, `npm run seo:audit` and the normal CI workflow. Check the preview HTTP robots response plus persistent HTML directives. After release check canonical public routes for HTTP 200, rendered content without JS, no noindex directive, HTML/OG canonical alignment, the social image HTTP response, robots and sitemap, key and contact file; verify that login and dashboards are still nonindexable. Search Console, Bing Webmaster Tools, and any account-specific tokens remain owner-managed. This verification establishes indexability, not actual indexing.

### Evidence-backed FAQ refinements

- **Try before signup:** “Can I try CampusBus without signing up?” belongs on the existing FAQ, not in a new thin page. The existing public demo offers Student, Driver and College Admin views with simulated data; the product FAQ and machine-readable summary explicitly separate it from live campus tracking.
- **Bus waiting intent:** “How can I spend less time waiting for my college bus?” now has a practical answer based on available position, freshness labels, optional estimates and campus announcements. No reduction in wait time or verified GPS accuracy is claimed.
- No search-volume, indexing or ranking claims are inferred. The visible FAQ and generated FAQPage graph use one source, and the homepage graph identifies the already-defined CampusBus application as its main entity.
