import { expect, test } from './support/test';
import {
  ROUTE_A,
  apiCall,
    busMarker,
  confirmEndTrip,
  densify,
  drawnRoutes,
  geo,
  holdAtStop,
  markerTransform,
  newSession,
  signIn,
  type Session
} from './support/trip';

// The integrated three-role workflow: admin assigns, driver receives and tracks, student selects and follows,
// admin watches. It changes driver1's assignment and always restores it, so it runs last (zz- prefix, one worker).

async function currentAssignment(page: Session['page']) {
  return ((await apiCall(page, 'GET', '/api/driver/assignment')).json as {
    assignment: { id: number; busId: number; routeId: number; busCode: string; routeName: string; routeCode: string } | null;
  }).assignment;
}

/** Status shown in the student's selected-bus panel. */
async function trackedBadge(page: Session['page']): Promise<string> {
  return ((await page.locator('.nb-tracked-head .badge').textContent()) ?? '').trim();
}

/** Next stop shown in the student's selected-bus panel. */
function trackedNextStop(page: Session['page']) {
  return page.locator('.nb-facts > div', { hasText: 'Next stop' }).locator('dd');
}

/** Walks the bus from its current point to `to`, one fix about every 90 m, which the server accepts. */
async function walkTo(driver: Session, from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<void> {
  for (const p of densify([from, to]).slice(1)) {
    await driver.context.setGeolocation(geo(p));
    await driver.page.waitForTimeout(5_800);
  }
}

test.describe('integrated three-role workflow', () => {
  test('assignment, notification, explicit student selection, GPS, stops, completion and cancellation stay in sync', async ({ browser }) => {
    test.setTimeout(540_000);
    const driver = await newSession(browser, { geo: true, start: ROUTE_A[0] });
    const student = await newSession(browser);
    const admin = await newSession(browser);
    const sessions: Session[] = [driver, student, admin];

    try {
      await signIn(driver.page, 'driver', 'driver1@campusbus.test');
      await expect(driver.page.getByRole('heading', { name: 'Assignment Notifications' })).toBeVisible();
      const driverId = ((await apiCall(driver.page, 'GET', '/api/auth/me')).json as { user: { id: number } }).user.id;
      const seeded = await currentAssignment(driver.page);
      if (!seeded) throw new Error('Demo driver1 has no seeded assignment.');
      const { id: seededId, busId, routeId, busCode, routeName, routeCode } = seeded;

      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await expect(admin.page.getByRole('heading', { name: 'Live Fleet Tracking' })).toBeVisible();
      await signIn(student.page, 'student', 'student@campusbus.test');
      await student.page.waitForURL(/\/student$/);

      try {
        // Start from a known state: the admin ends the seeded assignment. The driver's view clears without a reload.
        expect((await apiCall(admin.page, 'PATCH', `/api/admin/assignments/${seededId}`, { active: false })).status).toBe(200);
        await expect(driver.page.getByRole('heading', { name: 'No bus assigned yet' })).toBeVisible({ timeout: 15_000 });
        await expect(driver.page.locator('.nb-notif-item.is-unread', { hasText: 'Assignment ended' })).toBeVisible();
        await expect(busMarker(admin.page, busCode)).toHaveCount(0, { timeout: 15_000 });

        // 1-2. Admin assigns the bus and route to the same college's driver.
        expect((await apiCall(admin.page, 'POST', '/api/admin/assignments', { driverId, busId, routeId })).status).toBe(201);

        // 3. The driver's assignment updates without a reload, and the notification is persistent and actionable.
        await expect(driver.page.getByRole('link', { name: new RegExp(`My Bus.*${busCode}`) })).toBeVisible({ timeout: 15_000 });
        const received = driver.page.locator('.nb-notif-item.is-unread', { hasText: 'Assignment received' });
        await expect(received).toBeVisible();
        await expect(received).toContainText(busCode);
        await expect(received).toContainText(routeName);
        await expect(received.getByRole('link', { name: 'View current assignment' })).toHaveAttribute('href', '/driver/bus');

        // 4. Driver map draws the assigned route as a polyline with a real path, and shows its stops.
        const driverRoute = driver.page.locator('.nb-driver-map .leaflet-overlay-pane path.map-route-schematic');
        await expect(driverRoute).toHaveCount(1, { timeout: 15_000 });
        expect((await driverRoute.getAttribute('d')) ?? '').toMatch(/M[^L]*L/);
        // Stops are circle markers in the overlay pane: one per stop, so the route has at least two.
        await expect.poll(() => driver.page.locator('.nb-driver-map .leaflet-overlay-pane path.leaflet-interactive').count()).toBeGreaterThanOrEqual(2);

        // 5-6. Student-facing information reflects the assignment. The student must select the bus; none is chosen for them.
        await student.page.goto('/student');
        await expect(student.page.getByText('Select a bus to start tracking')).toBeVisible({ timeout: 15_000 });
        await student.page.getByRole('button', { name: `Track ${busCode}` }).click({ timeout: 15_000 });
        await expect(student.page.getByText('Select a bus to start tracking')).toHaveCount(0);
        await expect.poll(() => trackedBadge(student.page), { timeout: 20_000 }).toBe('Scheduled');
        await expect(student.page.getByText('Live location is unavailable for this bus')).toBeVisible();
        await expect(drawnRoutes(student.page).first()).toBeVisible();

        // 7. Driver starts the trip and shares GPS from Main Gate.
        await driver.page.getByRole('button', { name: 'Start trip and share location' }).click();
        await expect(driver.page.getByText(/Trip active since/)).toBeVisible();
        await expect(driver.page.getByText('Allowed')).toBeVisible({ timeout: 15_000 });
        await driver.context.setGeolocation(geo(ROUTE_A[0]!));

        // 8. Admin shows the live marker and the route in its colour. Student shows the same bus as live.
        await expect.poll(() => trackedBadge(student.page), { timeout: 30_000 }).toBe('Live');
        await expect(busMarker(admin.page, busCode)).toHaveCount(1, { timeout: 20_000 });
        await expect(busMarker(driver.page, busCode)).toHaveCount(1, { timeout: 20_000 });
        const adminRoute = admin.page.locator('.leaflet-overlay-pane path.fleet-route').first();
        await expect(adminRoute).toBeVisible({ timeout: 15_000 });
        expect(await adminRoute.getAttribute('stroke')).toMatch(/^#[0-9a-fA-F]{3,8}$/);
        await expect(admin.page.locator('.fleet-legend')).toContainText(`Route ${routeCode}`);

        // 9. Stop progression, first stop: holding at Main Gate confirms it and the next stop becomes Hostel Block.
        await holdAtStop(driver, ROUTE_A[0]!, 14_000);
        await expect(trackedNextStop(student.page)).toHaveText('Hostel Block (placeholder)', { timeout: 30_000 });
        await expect(driver.page.locator('.nb-trip-facts')).toContainText('Hostel Block (placeholder)', { timeout: 30_000 });
        // DIAG-START (temporary, remove before commit)
        admin.page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('DIAG_CONSOLE', m.type(), m.text().slice(0, 300)); });
        await admin.page.evaluate(() => {
          const w = window as unknown as { __clk: string[]; __probe: Element | null };
          w.__clk = [];
          document.addEventListener('click', (e) => w.__clk.push(`${e.eventPhase}:${(e.target as HTMLElement).className}`), true);
          const probe = [...document.querySelectorAll('.leaflet-marker-icon')].find((el) => el.textContent?.includes('CB-01')) ?? null;
          w.__probe = probe;
          if (probe) probe.setAttribute('data-diag', '1');
        });
        const diagMarker = admin.page.locator('.leaflet-marker-icon', { has: admin.page.locator('.bus-marker', { hasText: busCode }) });
        console.log('DIAG_MARKER_COUNT_BEFORE', await diagMarker.count(), 'box', JSON.stringify(await diagMarker.boundingBox()));
        await diagMarker.click();
        for (let i = 0; i < 12; i++) {
          const snap = await admin.page.evaluate(() => {
            const w = window as unknown as { __clk: string[]; __probe: Element | null };
            const popups = document.querySelectorAll('.fleet-popup');
            return {
              popups: popups.length,
              popupText: (popups[0]?.textContent ?? '').slice(0, 120),
              probeConnected: w.__probe ? w.__probe.isConnected : null,
              clicks: w.__clk.slice(-4),
              markers: document.querySelectorAll('.leaflet-marker-icon').length,
              selectedRow: document.querySelectorAll('[aria-selected="true"]').length
            };
          });
          console.log('DIAG_SAMPLE', i, JSON.stringify(snap));
          await admin.page.waitForTimeout(400);
        }
        // DIAG-END
        await expect(admin.page.locator('.fleet-popup .leaflet-popup-content')).toContainText('Hostel Block (placeholder)', { timeout: 20_000 });

        // 10. GPS movement: walking toward Hostel Block moves the marker on all three dashboards.
        const driverBefore = await markerTransform(driver.page, busCode);
        const studentBefore = await markerTransform(student.page, busCode);
        const adminBefore = await markerTransform(admin.page, busCode);
        await walkTo(driver, ROUTE_A[0]!, ROUTE_A[1]!);
        await expect.poll(() => markerTransform(driver.page, busCode), { timeout: 20_000 }).not.toBe(driverBefore);
        await expect.poll(() => markerTransform(student.page, busCode), { timeout: 20_000 }).not.toBe(studentBefore);
        await expect.poll(() => markerTransform(admin.page, busCode), { timeout: 20_000 }).not.toBe(adminBefore);

        // 11. Stop progression, second stop: Hostel Block confirmed, next stop becomes Library, on all three.
        await holdAtStop(driver, ROUTE_A[1]!, 14_000);
        await expect(trackedNextStop(student.page)).toHaveText('Library (placeholder)', { timeout: 30_000 });
        await expect(driver.page.locator('.nb-trip-facts')).toContainText('Library (placeholder)', { timeout: 30_000 });
        await expect(admin.page.locator('.fleet-popup .leaflet-popup-content')).toContainText('Library (placeholder)', { timeout: 20_000 });

        // 12. Trip completion updates all three dashboards.
        await confirmEndTrip(driver.page);
        await expect(driver.page.getByText(/Trip ended/)).toBeVisible();
        await expect.poll(() => trackedBadge(student.page), { timeout: 15_000 }).toBe('Scheduled');
        await expect(admin.page.getByRole('table', { name: 'Buses with a reported position' }).getByRole('row', { name: new RegExp(busCode) }).getByText('Scheduled'))
          .toBeVisible({ timeout: 15_000 });

        // 13. Cancellation: the driver's current assignment is ended and every view drops the tracking state.
        const active = await currentAssignment(driver.page);
        if (!active) throw new Error('Expected an active assignment before cancelling.');
        expect((await apiCall(admin.page, 'PATCH', `/api/admin/assignments/${active.id}`, { active: false })).status).toBe(200);
        await expect(driver.page.getByRole('heading', { name: 'No bus assigned yet' })).toBeVisible({ timeout: 15_000 });
        await expect(student.page.getByText(/no longer on this route/)).toBeVisible({ timeout: 20_000 });
        await expect(student.page.getByText('Select a bus to start tracking')).toBeVisible();
        await expect(busMarker(admin.page, busCode)).toHaveCount(0, { timeout: 15_000 });
      } finally {
        // Restore the seeded assignment whatever happened above, so later specs see the demo state.
        if (!(await currentAssignment(driver.page))) {
          expect((await apiCall(admin.page, 'POST', '/api/admin/assignments', { driverId, busId, routeId })).status).toBe(201);
        }
      }
    } finally {
      for (const s of sessions) await s.context.close();
    }
  });
});
