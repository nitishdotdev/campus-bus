# Browser storage and analytics release checkpoint

Source reviewed: launch draft PR #37 at 3a1f5a7a6e8aeb4ec86e617c4a1b720a9c7e0541. This checkpoint describes application behavior, not the policies of hosting providers or a legal certification.

| Behavior | Purpose and control | Source |
| --- | --- | --- |
| Host-only, HttpOnly session cookie (Secure in production; SameSite Strict) | Necessary authentication; signing out revokes the session. | server/src/lib/sessions.ts |
| Theme, tracked bus/route IDs and enabled browser alerts | Local user preferences. The tracked choice is revalidated against authorized current data. Alerts can be switched off in the dashboard or browser. Site-data clearing removes local storage. | client/src/lib/theme.ts, client/src/lib/trackedBus.ts, client/src/components/student/TransportNotifications.tsx |
| Service-worker cache | Stores the public offline fallback only. API requests, authenticated navigation data and GPS are not cached by this worker. | client/public/sw.js |
| Browser error reports | Best-effort first-party operational diagnostics. Client discards route identifiers and error text before transmission; backend normalizes again, requires authentication and rate-limits. | client/src/lib/clientMonitor.ts, server/src/routes/clientEvents.ts |
| Map tiles | OpenStreetMap receives requests for displayed live maps; no public landing map tile is required. A map tile request is not analytics consent. | client/src/pages/PublicPages.tsx, client/vercel.json |
| Optional analytics and advertising trackers | No provider integration in the reviewed application. Consent banner and provider activation are not applicable to the reviewed build. Hosted-only provider injection, if any, must be checked separately. | client/package.json, client/index.html, client/src/main.tsx |

If optional analytics is approved later, keep it disabled by default. Verify account access, cost, retention and actual network data before choosing a provider. Load no provider code or send optional events before opt-in. Provide equivalent accept and reject actions, a durable choice, a persistent way to withdraw, and verify before/after network behavior including reload. Do not send account, chat, session, raw URL, location or route identifiers. Do not place necessary account/session operations behind this preference.

The [official MeitY DPDP materials](https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa) detail phased implementation. Confirm service/operator responsibility, appropriate basis, applicable disclosures, retention and institutional obligations with the owner and, when appropriate, counsel before claiming legal compliance. Do not infer hosted settings or that statutory coverage is complete from this source audit.
