import type { Browser } from '@playwright/test';

/** True when the test runs on the Chromium engine, the only engine whose emulated GPS needs no shim. */
export function isChromium(browser: Browser): boolean {
  return browser.browserType().name() === 'chromium';
}

// Firefox and WebKit emulated GPS stamps each fix about one day ahead of the page clock (CI evidence: a fix
// timestamp of 1796745808157 against Date.now() 1796659437332). The server rightly rejects such samples as
// FUTURE_TIMESTAMP, so the bus never goes live. Chromium is not affected and is not shimmed. This shim re-stamps a
// fix only when it is more than a minute from the page clock. Position, accuracy and the app's ordering stay as sent.
export const REBASE_FIX_TIMESTAMPS = `(() => {
  const geo = navigator.geolocation;
  if (!geo) return;
  const rebase = (position) =>
    Math.abs(position.timestamp - Date.now()) <= 60000 ? position : { coords: position.coords, timestamp: Date.now() };
  for (const name of ['watchPosition', 'getCurrentPosition']) {
    const original = geo[name].bind(geo);
    Object.defineProperty(geo, name, {
      configurable: true,
      value: (success, error, options) => original((position) => success(rebase(position)), error, options)
    });
  }
})();`;

// Firefox and WebKit headless never answer the permission prompt for a context without geolocation, so the
// browser never reports a denial. This init script delivers the denial the browser would give, through the same
// Geolocation API the app calls. The app's handling of PERMISSION_DENIED is what the test checks.
export const DENY_GEOLOCATION = `(() => {
  const geo = navigator.geolocation;
  if (!geo) return;
  const denial = { code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  const deny = (success, error) => { setTimeout(() => error && error(denial), 0); return 1; };
  Object.defineProperty(geo, 'watchPosition', { configurable: true, value: deny });
  Object.defineProperty(geo, 'getCurrentPosition', { configurable: true, value: deny });
  Object.defineProperty(geo, 'clearWatch', { configurable: true, value: () => undefined });
})();`;
