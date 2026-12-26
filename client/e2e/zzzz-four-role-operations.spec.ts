import { expect, test, type Page, type WebSocketRoute } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { operationalCollege } from './support/operational-college';
import { apiCall, busMarker, confirmEndTrip, geo, markerTransform, newSession, PASSWORD, ROUTE_A, signIn } from './support/trip';

type Bus = { forecast: { stops: { position: number; arrivalAt: string }[] } | null; busId: number; busCode: string; routeId: number; tripActive: boolean; tripId: number | null;
  position: null | {lat: number; lng: number} };
async function checked<T>(page: Page, method: Parameters<typeof apiCall>[1], path: string, status: number, body?: unknown) {
  const res = await apiCall(page, method, path, body);
  expect(res.status, method + ' ' + path).toBe(status);
  return res.json as T;
}
const fleet = async (page: Page, path: string) => (await checked<{buses: Bus[]}>(page, 'GET', path, 200)).buses;

// All accounts and GPS coordinates are synthetic. The existing harness replaces the external tile images only;
// sessions, endpoints, telemetry, Socket.IO traffic, constraints and persistent history run against the real app.
test('a newly enabled college runs one complete four-role transport service', async ({browser}) => {
  const college = await operationalCollege();
  const [admin, student, driver, other] = await Promise.all([
    newSession(browser), newSession(browser), newSession(browser, {geo: true, start: ROUTE_A[0]}), newSession(browser)
  ]);
  const A = admin.page, S = student.page, D = driver.page;
  const operator = await newSession(browser);
  const P = operator.page;
  const sockets: WebSocketRoute[] = [];
  // Forward the real traffic without inventing any packets; later disconnect only this student's socket.
  await S.routeWebSocket(url => url.pathname === '/socket.io/', ws => { sockets.push(ws); ws.connectToServer(); });
  const busCode = 'OP-' + college.tag.slice(0, 8);
  const stop = ROUTE_A[0]!;
  const stops = [{position: 0, name: 'Test gate', ...stop}, {position: 1, name: 'Test library', ...ROUTE_A[1]!}];
  const routeName = 'Two-stop campus service';
  try {
    await test.step('student explicitly enrolls at the new public college', async () => {
      await S.goto('/signup');
      const select = S.getByLabel('Your college');
      await S.getByLabel('Search colleges').fill(college.name);
      await expect(select.locator('option[value="' + college.slug + '"]')).toHaveCount(1);
      await expect(select).toHaveValue('');
      await select.selectOption(college.slug);
      await S.getByLabel('Full name').fill('Operational student');
      await S.getByLabel('Email').fill(college.email('student'));
      await S.getByLabel('Password (10+ characters)').fill(PASSWORD);
      await S.getByLabel(/I agree to the/).check();
      await S.getByRole('button', {name: 'Create account'}).click();
      await expect(S).toHaveURL(/\/student$/);
      expect((await checked<{campus: {name:string}}>(S, 'GET', '/api/campus', 200)).campus.name).toBe(college.name);
    });

    await signIn(A, 'admin', college.email('admin'));
    const {bus, route, driverId} = await test.step('college administrator creates bus, route, stops and driver', async () => {
      const {bus} = await checked<{bus:{id:number}}>(A, 'POST', '/api/admin/buses', 201, {code: busCode, capacity: 32});
      const {route} = await checked<{route:{id:number; stops: typeof stops}}>(A, 'POST', '/api/admin/routes', 201, {name: routeName, stops});
      expect(route.stops.map(({position,name,lat,lng}) => ({position,name,lat,lng}))).toEqual(stops);
      const {user} = await checked<{user:{id:number;role:string}}>(A, 'POST', '/api/admin/drivers', 201,
        {fullName: 'Operational driver', email: college.email('driver'), password: PASSWORD});
      expect(user.role).toBe('driver');
      expect(await fleet(S, '/api/buses')).toEqual([]);
      return {bus, route, driverId: user.id};
    });
    await test.step('administrator sees why the new bus is hidden, with accessible setup links', async () => {
      const selector = 'section[aria-labelledby="fleet-setup-title"]';
      await A.goto('/admin');
      const setup = A.getByRole('region', {name:'Fleet setup'});
      await expect(setup.getByRole('status')).toContainText('1 enabled bus, 1 without an active assignment, 0 visible to students.');
      const assertContrast = async () => {
        const results = await accessibilityScan(A).withTags(['wcag2aa']).include(selector).analyze();
        expect(results.violations.filter(v => v.id === 'color-contrast')).toEqual([]);
      };
      await assertContrast();
      await A.goto('/admin/settings');
      const darkTheme = A.getByRole('button', {name:'Dark theme'});
      await darkTheme.click();
      await expect(A.locator('html')).toHaveAttribute('data-theme', 'dark');
      await A.goto('/admin');
      await expect(setup).toBeVisible();
      await assertContrast();
      await expect(setup.getByRole('link', {name:'Manage routes and stops'})).toHaveAttribute('href', '/admin/routes');
      await expect(setup.getByRole('link', {name:'Manage drivers'})).toHaveAttribute('href', '/admin/drivers');
      const assignment = A.getByRole('navigation', {name:'Operations shortcuts'}).getByRole('link', {name:'New assignment', exact:true});
      await expect(assignment).toHaveAttribute('href', '/admin/assignments#assign');
      await expect(A.locator('a[href="/admin/assignments#assign"]')).toHaveCount(1);
      await assignment.click();
      await expect(A.getByRole('button', { name: 'Assign a driver', exact: true })).toBeVisible();
      await expect(A.getByRole('form', { name: 'Create assignment' })).toBeVisible();
      await expect(A).toHaveURL(/\/admin\/assignments#assign$/);
      await A.goto('/admin/settings');
      await darkTheme.click();
      await expect(A.locator('html')).toHaveAttribute('data-theme', 'light');
      await A.goto('/admin');
    });

    await test.step('driver receives and accepts assignment; student chooses the bus', async () => {
      await signIn(D, 'driver', college.email('driver'));
      await expect(D.getByRole('heading', {name:'No bus assigned yet'})).toBeVisible();
      const {assignmentId} = await checked<{assignmentId:number}>(A, 'POST', '/api/admin/assignments', 201,
        {busId: bus.id, routeId: route.id, driverId});
      await expect(D.locator('.nb-notif-item', {hasText:'Assignment received'}).first()).toContainText(busCode);
      await D.getByRole('link', {name:new RegExp('My Bus.*' + busCode)}).click();
      await D.getByRole('button', {name:'Accept assignment'}).click();
      await expect(D.getByText(/Assignment accepted/)).toBeVisible();
      const {assignment,activeTrip} = await checked<{assignment:{id:number;acknowledgedAt:string};activeTrip:unknown}>(D,'GET','/api/driver/assignment',200);
      expect(assignment.id).toBe(assignmentId);
      expect(Date.parse(assignment.acknowledgedAt)).toBeGreaterThan(0);
      expect(activeTrip).toBeNull();
      await S.goto('/student/routes/' + route.id);
      await S.getByLabel('Preferred boarding stop').selectOption({ label: 'Test library' });
      await S.getByRole('button', { name: 'Set as preferred route' }).click();
      await expect(S.getByText('Boarding preference saved.')).toBeVisible();
      await S.goto('/student');
      await S.getByRole('button', {name:'Track ' + busCode}).click();
      await expect(S.getByText('Live location is unavailable for this bus')).toBeVisible();
      expect(await fleet(S,'/api/buses')).toEqual([expect.objectContaining({busId:bus.id,routeId:route.id,tripActive:false,position:null})]);
      await A.goto('/admin');
      await expect(A.getByText('Active buses', {exact:true})).toBeVisible();
      await expect(A.getByRole('region', {name:'Fleet setup'})).toHaveCount(0);
      await expect(busMarker(A,busCode)).toHaveCount(0);
      await other.page.goto('/signup');
      await checked(other.page, 'POST', '/api/auth/signup', 201, {
        email: college.email('observer'), fullName: 'Separate campus observer', password: PASSWORD, collegeSlug: 'existing-campus'
      });
      const peerCampus = await checked<{campus:{name:string}}>(other.page, 'GET', '/api/campus', 200);
      expect(peerCampus.campus.name).not.toBe(college.name);
      const foreign = await fleet(other.page, '/api/buses');
      expect(foreign.length).toBeGreaterThan(0);
      expect(foreign.map(b => b.busId)).not.toContain(bus.id);
    });

    const tripId = await test.step('geolocation fixture sends an accepted fix; authorized maps agree', async () => {
      const [name, ...parts] = college.platformCookie.split('=');
      await operator.context.addCookies([{ name: name!, value: parts.join('='), url: 'http://127.0.0.1:5173' }]);
      await P.goto('/super-admin/dashboard?view=fleet');
      await P.getByLabel('Search fleet').fill(busCode);
      await P.getByRole('button', { name: busCode + ' details' }).click();
      await expect(P.getByRole('dialog')).toContainText('No active trip');
      // Playwright supplies coordinates but no velocity. Supply only that sensor field.
      await D.addInitScript(() => {
        Object.defineProperty(GeolocationCoordinates.prototype, 'speed', { get: () => 6 });
      });
      await D.goto('/driver');
      const accepted = D.waitForResponse(async r => /\/api\/driver\/trips\/\d+\/telemetry$/.test(r.url()) &&
        r.status() === 200 && (await r.json()).accepted === true);
      // Exercise normal Geolocation API input with Playwright's simulated device, not physical GPS.
      await D.getByRole('button',{name:'Start trip and share location'}).click();
      await expect(D.getByText(/Trip active since/)).toBeVisible();
      await driver.context.setGeolocation(geo(stop));
      await accepted;
      const live = await fleet(A, '/api/admin/fleet');
      expect(live).toEqual([expect.objectContaining({busId:bus.id,routeId:route.id,tripActive:true,position:expect.objectContaining(stop)})]);
      expect((await fleet(S,'/api/buses'))[0]).toMatchObject({busId:bus.id,tripActive:true,tripId:live[0]!.tripId,position:stop});
      await expect(busMarker(A,busCode)).toBeVisible();
      await expect(busMarker(S,busCode)).toBeVisible();
      expect(live[0]!.forecast?.stops.map(s => s.position)).toEqual([0, 1]);
      const studentBus = (await fleet(S, '/api/buses'))[0]!;
      expect(studentBus.forecast?.stops.map(s => s.position)).toEqual([0, 1]);
      await expect(S.locator('.nb-trip-route')).toContainText('min');
      await expect(S.locator('.nb-boarding-summary')).toContainText('Boarding at Test library');
      await expect(S.locator('.nb-boarding-summary')).toContainText('Low confidence');
      await expect(D.getByText(/Low confidence/).first()).toBeVisible();
      await expect(P.getByRole('dialog')).toContainText('Low confidence');
      await expect(P.locator(".sa-tile").filter({hasText: "Live ETAs"}).locator(".sa-tile-value")).toHaveText("1");
      await expect(P.getByRole('dialog')).toContainText('Running');
      expect(await P.locator('.sa-bus-facts dd').evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth).length)).toBe(0);
      const blocked = await checked<{error:{code:string}}>(A,'DELETE','/api/admin/buses/' + bus.id,409);
      expect(blocked.error.code).toBe('TRIP_ACTIVE');
      expect(live[0]!.tripId).not.toBeNull();
      return live[0]!.tripId!;
    });

    await test.step('Overview opens bus details even when that bus is not on the first management page', async () => {
      const fillers: number[] = [];
      try {
        for (let n = 0; n < 20; n++) {
          const filler = await checked<{bus: {id:number}}>(A, 'POST', '/api/admin/buses', 201,
            {code: 'A-LINK-' + String(n).padStart(2, '0'), capacity: 20});
          fillers.push(filler.bus.id);
        }
        const pageOne = await checked<{items: {id:number}[]; total:number}>(A, 'GET', '/api/admin/buses?limit=20', 200);
        expect(pageOne.total).toBe(21);
        expect(pageOne.items.map(b => b.id)).not.toContain(bus.id);

        await A.goto('/admin');
        await A.getByRole('button', {name: 'Select bus ' + busCode}).click();
        await A.getByRole('button', {name:'View bus details'}).click();
        expect(new URL(A.url()).searchParams.get('bus')).toBe(String(bus.id));
        await expect(A.getByRole('heading', {name:'Bus details', exact:true})).toBeVisible();
        const linkedBus = A.getByRole('row', {name:new RegExp(busCode)});
        await expect(linkedBus).toContainText('32');
        await expect(linkedBus.getByRole('button', {name:'Edit bus ' + busCode})).toBeVisible();
        await expect(A.getByRole('rowheader', {name:/^A-LINK-/})).toHaveCount(0);

        await A.getByRole('link', {name:'Show all buses'}).click();
        await expect(A.getByRole('heading', {name:'Fleet (Buses)', exact:true})).toBeVisible();
        await expect(A.getByRole('rowheader', {name:/^A-LINK-/})).toHaveCount(20);
        await expect(A.getByRole('rowheader', {name:busCode})).toHaveCount(0);

        await A.goto('/admin/buses?bus=' + Number.MAX_SAFE_INTEGER);
        await expect(A.getByText('This bus is not available in your college. It may have been deleted.')).toBeVisible();
        await A.goto('/admin/buses?bus=invalid');
        await expect(A.getByRole('alert')).toHaveText('This bus link is invalid.');
        await checked(A, 'GET', '/api/admin/buses?id=invalid', 400);

        const outsideAdmin = await newSession(browser);
        try {
          await signIn(outsideAdmin.page, 'admin', 'admin@campusbus.test');
          const external = await checked<{items:unknown[];total:number}>(outsideAdmin.page, 'GET',
            '/api/admin/buses?id=' + bus.id, 200);
          expect(external).toMatchObject({items: [], total: 0});
        } finally {
          await outsideAdmin.context.close();
        }
      } finally {
        for (const id of fillers) await checked(A, 'DELETE', '/api/admin/buses/' + id, 200);
      }
    });

    await test.step('a disconnected student resubscribes to the same trip and catches up', async () => {
      const connection = S.locator('#live-panel .nb-conn');
      await expect(connection).toHaveText('Connected');
      await expect.poll(() => sockets.length).toBeGreaterThan(0);
      const before = await markerTransform(S, busCode);
      expect(before).not.toBeNull();
      await student.context.setOffline(true);
      for (const ws of sockets) ws.close();
      await expect(connection).toHaveText(/Reconnecting/);
      await expect(S.locator('.nb-boarding-summary')).toContainText('No reliable ETA');
      const moved = {lat:stop.lat + 0.00012, lng:stop.lng};
      await driver.context.setGeolocation(geo(moved));
      await expect.poll(async () => (await fleet(A,'/api/admin/fleet'))[0]?.position?.lat).toBeCloseTo(moved.lat,6);
      await student.context.setOffline(false);
      await expect(connection).toHaveText('Connected');
      await expect(busMarker(S,busCode)).toBeVisible();
      await expect.poll(() => markerTransform(S, busCode)).not.toBe(before);
      await expect(S.locator('.nb-tracked-head')).toContainText(busCode);
      expect((await fleet(S,'/api/buses'))[0]).toMatchObject({busId:bus.id,tripId,position:moved});
    });

    await test.step('trip history persists; published and archived notices reach students and drivers', async () => {
      // Confirm dwell after reconnect, without depending on an arbitrary sleep.
      await expect.poll(async () => {
        await driver.context.setGeolocation(geo({ lat: stop.lat + 0.00015, lng: stop.lng }));
        const active = (await fleet(A, '/api/admin/fleet'))[0]!;
        return active.forecast?.stops.map(s => s.position);
      }).toEqual([1]);
      await expect(S.locator('.nb-trip-route li').first()).toContainText('Passed');
      await expect(S.locator('.nb-trip-route li').first()).not.toContainText('min');
      await expect(P.getByRole('dialog')).toContainText('Test library');
      await confirmEndTrip(D);
      await expect(P.getByRole('dialog')).toContainText('No active trip');
      await expect(D.getByText(/Trip ended/)).toBeVisible();
      await expect(S.locator('.nb-tracked-head .badge')).toHaveText('Scheduled');
      expect((await fleet(A, '/api/admin/fleet'))[0]!.forecast).toBeNull();
      expect((await fleet(S, '/api/buses'))[0]!.forecast).toBeNull();
      const history = await checked<{items:unknown[]}>(D,'GET','/api/driver/trips?status=ended',200);
      expect(history.items).toContainEqual(expect.objectContaining({id:tripId, status:'ended', busCode, routeName, endedAt:expect.any(String)}));
      await Promise.all([S.goto('/student/announcements'), D.goto('/driver/announcements')]);
      for (const p of [S,D]) await expect(p.getByRole('heading',{level:1,name:'Announcements'})).toBeVisible();
      const title = 'Operational service notice ' + college.tag;
      const {announcement} = await checked<{announcement:{id:number;published:boolean}}>(A,'POST','/api/admin/announcements',201,{title,body:'Notice for the assigned test campus only.'});
      expect(announcement.published).toBe(true);
      for (const p of [S,D]) await expect(p.getByRole('heading',{name:new RegExp(title)})).toBeVisible();
      for (const p of [S,D]) {
        const published = await checked<{items:{id:number;title:string;body:string}[]}>(p,'GET','/api/announcements',200);
        expect(published.items).toContainEqual(expect.objectContaining({
          id:announcement.id, title, body:'Notice for the assigned test campus only.'
        }));
      }
      const foreign = await checked<{items:{id:number}[]}>(other.page,'GET','/api/announcements',200);
      expect(foreign.items.map(x => x.id)).not.toContain(announcement.id);
      await checked(A,'DELETE','/api/admin/announcements/' + announcement.id,200);
      for (const p of [S,D]) await expect(p.getByRole('heading',{name:new RegExp(title)})).toHaveCount(0);
      for (const p of [S,D]) {
        const remaining = await checked<{items:{id:number}[]}>(p,'GET','/api/announcements',200);
        expect(remaining.items.map(item => item.id)).not.toContain(announcement.id);
      }
    });
    await test.step('settings persist and the college admin has no platform operations', async () => {
      await A.goto('/admin/settings');
      const contact = A.getByLabel('Transport contact email');
      await contact.fill(college.email('transport'));
      await A.getByRole('button',{name:'Save college settings'}).click();
      await expect(A.getByText('College settings saved.')).toBeVisible();
      await A.reload(); await expect(contact).toHaveValue(college.email('transport'));
      await A.goto('/admin/users');
      await expect(A.getByRole('heading',{name:'Users',exact:true})).toBeVisible();
      await expect(A.getByText(/create administrator|revoke all sessions/i)).toHaveCount(0);
      const denied = await checked<{error:{code:string}}>(A,'GET','/api/super-admin/overview',403);
      expect(denied.error.code).toBe('FORBIDDEN_SCOPE');
    });
    if (process.env.CAMPUSBUS_CAPTURE === '1' && browser.browserType().name() === 'chromium') {
      // Disposable loopback accounts only. Never capture credentials, MFA or session storage.
      const capture = async (page: Page, role: string, url: string, ready: string) => {
        await page.goto(url);
        await expect(page.locator(ready).first()).toBeVisible();
        for (const width of [1280, 390, 320, 480, 768, 1024, 1440, 1920]) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate(async () => {
            await document.fonts.ready;
            window.scrollTo(0, 0);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          const measured = await page.evaluate(() => ({
            width: document.documentElement.scrollWidth,
            viewport: innerWidth,
            api: performance.getEntriesByType('resource').filter(r => r.name.includes('/api/')).length
          }));
          console.log('Layout', role, width, JSON.stringify(measured));
          expect(measured.width, role + ' at ' + width).toBeLessThanOrEqual(measured.viewport + 1);
          if (width === 390 || width === 1280) {
            await page.screenshot({ path: 'dashboard-evidence/' + role + '-' + width + '.jpg', quality: 80, animations: 'disabled' });
          }
        }
      };
      await Promise.all([
        capture(A, 'admin', '/admin', '#live-fleet-title'),
        capture(S, 'student', '/student', '.nb-tracked'),
        capture(D, 'driver', '/driver', '#driver-welcome-heading'),
        capture(P, 'platform', '/super-admin/dashboard', '.sa-overview')
      ]);
      await capture(A, 'route-builder', '/admin/routes?new=1', 'form[aria-label="Create route"], #route-name');
      const visitor = await newSession(browser);
      try { await capture(visitor.page, 'signup', '/signup', '#college-search'); }
      finally { await visitor.context.close(); }
    }
    await test.step('suspension revokes sessions and reactivation records both transitions', async () => {
      const closed = await college.lifecycle('suspend');
      expect(closed.effects.revokedSessions).toBeGreaterThanOrEqual(3);
      const denied = await A.request.get('/api/admin/fleet');
      expect(denied.status()).toBe(401);
      const reopened = await college.lifecycle('reactivate');
      expect(reopened.history).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'college.suspended', actorId: expect.any(Number) }),
        expect.objectContaining({ action: 'college.reactivated', actorId: expect.any(Number) })
      ]));
      expect((await A.request.get('/api/admin/fleet')).status()).toBe(401);
      await signIn(A, 'admin', college.email('admin'));
      expect((await fleet(A, '/api/admin/fleet'))[0]?.busId).toBe(bus.id);
    });
  } finally {
    await Promise.all([admin,student,driver,other,operator].map(s => s.context.close()));
    await college.close();
  }
});
