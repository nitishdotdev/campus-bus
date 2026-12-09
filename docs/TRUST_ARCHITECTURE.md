# Trust architecture

This describes which party is trusted to say what, and where each claim is enforced.

## Paths into the backend

| Path | Who calls it | Credential | Enforced by |
| --- | --- | --- | --- |
| Browser REST, same origin (`/api/*` on the Vercel domain) | Students, drivers, administrators | Session cookie plus CSRF token | Vercel proxy adds `x-campusbus-proxy-key`; backend requires it in production (`app.ts`, `/api` guard); session loaded per request |
| Browser WebSocket to Render (`VITE_SOCKET_URL`) | Signed-in browsers | Single-use socket ticket issued by `POST /api/auth/socket-ticket` | `realtime/hub.ts` handshake; origin allow-list; sockets revalidated on revocation |
| Platform health (`/api/health`, `/api/ready`) | Render health checks, `scripts/wait-for-render.sh`, smoke tests | None | Probe paths are exempt from the proxy key by design; they expose no tenant data |
| Operator tooling (`npm run db:migrate`, recovery CLI, admin audit) | Operators with database credentials | Database URL in the operator's environment | Not reachable over HTTP |

## What the Vercel proxy asserts

`client/api/proxy.js` forwards a fixed list of request headers. It sets:

- `x-campusbus-client-ip` from `x-vercel-forwarded-for` (set by the platform, not by the caller). A value that is not a single IP is dropped.
- `x-campusbus-proxy-key` from its own environment variable (`API_PROXY_SECRET`).

A client that sends its own `x-campusbus-client-ip` or `x-campusbus-proxy-key` gets neither forwarded. Without a valid key the backend ignores the client address header, so a direct caller cannot choose its own rate-limit bucket.

## What the backend trusts

- A request with a valid proxy key is treated as having come through Vercel. Its client address is then used for rate limits (`lib/rateLimitAddress.ts`).
- A request without a valid key, in production, is refused on every `/api` path except the two probes (`503 BACKEND_UNAVAILABLE`).
- Identity is never taken from headers. It comes from the session cookie (hashed token lookup) or the socket ticket.

## Shared secret rotation

`API_PROXY_SECRET` must be identical on Vercel (`campus-bus-yjtp`, production) and Render (`campus-bus-klef`). It is required at backend startup in production. To rotate:

1. Generate a new value of at least 32 characters.
2. Set it on Render and deploy the backend (new requests with the old key fail).
3. Set it on Vercel and redeploy the frontend.
4. Confirm `GET /api/config` through the Vercel domain returns 200.

Between steps 2 and 3, the API is unavailable through Vercel. Rotate in a maintenance window.

## Not in scope

- The proxy secret is never sent to the browser. It is not in any `VITE_*` variable.
- Logs record whether a key was present, never its value (`logger.warn` in the `/api` guard).
