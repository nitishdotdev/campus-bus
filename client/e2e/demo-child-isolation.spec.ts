import { expect, isOsmTileRequest, test } from './support/test';

const childRoutes = {
  student: ['buses', 'chat', 'routes', 'schedules', 'announcements', 'settings'],
  driver: ['trips', 'bus', 'live-location', 'announcements', 'history', 'settings'],
  admin: ['buses', 'routes', 'drivers', 'trips', 'assignments', 'announcements', 'users', 'students', 'reports', 'settings', 'alerts', 'chat-reports', 'activity']
};

for (const [role, paths] of Object.entries(childRoutes)) {
  test(`direct ${role} demo links keep exploration separate from real accounts and services`, async ({ page, baseURL }) => {
    const appOrigin = new URL(baseURL!).origin;
    const network: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const { pathname, origin } = new URL(request.url());
      if (/^\/(api|socket\.io)(\/|$)/.test(pathname) ||
          (origin !== appOrigin && ['fetch', 'xhr', 'image'].includes(request.resourceType()) && /^https?:/.test(origin) && !isOsmTileRequest(request))) {
        network.push(`${request.method()} ${pathname}`);
      }
    });
    page.on('websocket', socket => {
      const { pathname, host } = new URL(socket.url());
      // The Vite dev server has its own root-level hot-reload socket.
      if (pathname !== '/' || host !== new URL(appOrigin).host) network.push(`WebSocket ${pathname}`);
    });
    await page.addInitScript(() => {
      if (!navigator.geolocation) return;
      for (const method of ['watchPosition', 'getCurrentPosition']) {
        Object.defineProperty(navigator.geolocation, method, { value: () => {
          document.documentElement.dataset.demoGpsRequested = method;
          throw new Error('Device GPS requested in demo');
        } });
      }
    });

    for (const child of paths) {
      await test.step(child, async () => {
        const path = `/demo/${role}/${child}`;
        await page.goto(path);
        const dashboard = page.locator('.demo-body');
        await expect(dashboard.locator('h1').first()).toBeAttached();
        await expect(dashboard.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
        expect(new URL(page.url()).pathname).toBe(path);
        await expect(dashboard.locator('a[href^="/account/"], a[href^="/super-admin"], a[href^="/student"], a[href^="/driver"], a[href^="/admin"]')).toHaveCount(0);
        if (child === 'settings') {
          await expect(dashboard.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
          await expect(dashboard.getByRole('link', { name: 'Change password' })).toHaveCount(0);
        }
        if (role === 'student' && child === 'routes') {
          await dashboard.getByRole('link', { name: /View live map/ }).first().click();
          await expect(page).toHaveURL(/\/demo\/student\/routes\/\d+$/);
          await expect(dashboard.locator('#route-title')).toBeVisible();
        }
        expect(await page.locator('html').getAttribute('data-demo-gps-requested')).toBeNull();
        expect(network).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
  });
}
