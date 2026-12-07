/**
 * Every browser context gets its own client address, as each real student or driver has behind the production proxy.
 * The backend honours x-campusbus-client-ip only with the run's proxy key (API_PROXY_SECRET), so the per-address
 * API limit counts one client per context. Without this, the whole suite shares one address and one budget.
 */
let contexts = 0;

export function e2eClientHeaders(): Record<string, string> {
  const key = process.env.E2E_PROXY_SECRET;
  if (!key) throw new Error('E2E_PROXY_SECRET is not set. Run the suite through client/playwright.config.ts.');
  contexts += 1;
  // 10.20.0.1 to 10.20.255.254: unique for each context in a run.
  const ip = `10.20.${Math.floor(contexts / 254) % 256}.${(contexts % 254) + 1}`;
  return { 'x-campusbus-proxy-key': key, 'x-campusbus-client-ip': ip };
}

/** Options for a context created by hand: its own client address. */
export function clientContextOptions(): { extraHTTPHeaders: Record<string, string> } {
  return { extraHTTPHeaders: e2eClientHeaders() };
}
