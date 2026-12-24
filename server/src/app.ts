import { createAppWithMounts, type AppOptions } from './appCore.js';
import { platformMounts } from './appPlatform.js';
import { tenantMounts } from './appTenant.js';

export { DEFAULT_RATE_LIMITS, isTenantBrokerRoute } from './appCore.js';
export type { AppOptions, RateLimits, TenantPlane } from './appCore.js';
export { createIsolatedPlatformApp } from './appPlatform.js';
export { createIsolatedTenantApp } from './appTenant.js';

/** Combined app retained for development and disposable integration fixtures only. */
export function createApp(opts: AppOptions) {
  return createAppWithMounts(opts, { ...platformMounts, ...tenantMounts });
}
