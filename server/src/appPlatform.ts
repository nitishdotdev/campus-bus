import { passwordLoginLimits, platformLoginSessionLimit } from './middleware/passwordLogin.js';
import { authRouter } from './routes/auth.js';
import { superAdminRouter } from './routes/superAdmin.js';
import { platformOperationsRouter } from './routes/platformOperations.js';
import { platformAnalyticsRouter } from './routes/platformAnalytics.js';
import { preflightGoogleSearch } from './services/googleSearchPreflight.js';
import { searchBootstrapRouter } from './routes/searchBootstrap.js';
import { feedbackRouter } from './routes/feedback.js';
import { analyticsConsentRouter } from './routes/analyticsConsent.js';
import { platformFleetRouter } from './routes/platformFleet.js';
import { platformUsersRouter } from './routes/platformUsers.js';
import { createIsolatedPlatformAppWithMounts, type AppOptions, type AppRouteMounts } from './appCore.js';

/** Platform-only route imports. Tenant process never loads this module. */
export const platformMounts: AppRouteMounts = {
  platform(app, { opts, limits }) {
    const { db, config, hub }=opts;
    const loginLimits = passwordLoginLimits(config, limits);
    app.post('/api/auth/login', ...loginLimits);
    app.post('/api/super-admin/login', ...loginLimits, platformLoginSessionLimit(limits));
    app.use('/api/auth', authRouter({ db, config, hub, limits }));
    app.use('/api/super-admin', superAdminRouter({ db, config, hub, limits, runtimeCollegeBindings: opts.runtimeCollegeBindings }));
    // Mounted after superAdminRouter: its middleware (no-store headers, idle-clock refresh on writes) runs first.
    app.use('/api/super-admin', platformUsersRouter({ db, hub, config }));
    app.use('/api/super-admin', platformFleetRouter(db, config.thresholds));
    app.use('/api/super-admin', platformOperationsRouter(db, hub, config));
    app.use('/api/super-admin', platformAnalyticsRouter(db, config, opts.readSearch));
    app.use('/api/super-admin', searchBootstrapRouter({ googlePreflight: preflightGoogleSearch }));
    app.use('/api', feedbackRouter(db));
    app.use('/api', analyticsConsentRouter(db, config));
  }
};
export function createIsolatedPlatformApp(opts: AppOptions & { runtimeCollegeBindings: ReadonlySet<number> }) {
  return createIsolatedPlatformAppWithMounts(opts, platformMounts);
}
