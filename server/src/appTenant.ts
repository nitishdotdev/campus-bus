import { adminRouter } from './routes/admin.js';
import { driverRouter } from './routes/driver.js';
import { chatRouter } from './routes/chat.js';
import { serviceNoticesRouter } from './routes/serviceNotices.js';
import { notificationsRouter } from './routes/notifications.js';
import { publicRouter } from './routes/public.js';
import { clientEventsRouter } from './routes/clientEvents.js';
import { createIsolatedTenantAppWithMounts, type AppOptions, type AppRouteMounts, type TenantPlane } from './appCore.js';

/** Tenant-only route imports. Platform process never loads this module. */
export const tenantMounts: AppRouteMounts = {
  tenantBefore(app, { opts, tenant }) {
    const { db, config, hub }=opts;
    app.use('/api', publicRouter({ db, config, activity: tenant?.observeActivity }));
    app.use('/api', clientEventsRouter());
    app.use('/api', serviceNoticesRouter(db));
    app.use('/api', chatRouter({ db, config, hub }));
    app.use('/api/notifications', notificationsRouter(db, config));
  },
  tenantAfter(app, { opts, limits, tenant }) {
    const { db, config, hub }=opts;
    app.use('/api/driver', driverRouter({ db, config, hub, limits, activity: tenant?.observeActivity }));
    app.use('/api/admin', adminRouter({ db, config, hub, activity: tenant?.observeActivity }));
  }
};
export function createIsolatedTenantApp(opts: AppOptions & { tenant: TenantPlane }) {
  return createIsolatedTenantAppWithMounts(opts, tenantMounts);
}
