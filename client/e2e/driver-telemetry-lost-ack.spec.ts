import type { BusLive } from '@campusbus/shared';
import { expect, test, type Page, type Route } from './support/test';
import { operationalCollege } from './support/operational-college';
import { apiCall, newSession, PASSWORD, ROUTE_A, signIn } from './support/trip';

const telemetry = /\/api\/driver\/trips\/(\d+)\/telemetry$/;

// Register and await the one-shot handler before triggering its request. The test owns each paused
// route; route.fetch() talks to the real backend once, without releasing a response to the page.
async function nextSend(page: Page) {
  let capture!: (route: Route) => void;
  const request = new Promise<Route>(resolve => { capture = resolve; });
  await page.route(telemetry, capture, { times: 1 });
  return { request };
}

async function call<T>(page: Page, method: 'GET' | 'POST', path: string, expected: number, body?: unknown) {
  const res = await apiCall(page, method, path, body);
  expect(res.status, method + ' ' + path).toBe(expected);
  return res.json as T;
}

test('a driver recovers a lost telemetry acknowledgement without re-dating or duplicating the fix', async ({browser}) => {
  const college = await operationalCollege();
  const [admin, driver] = await Promise.all([newSession(browser), newSession(browser, {geo: true})]);
  const A = admin.page, D = driver.page;
  let tripId = 0;
  try {
    // The device produces one ordinary emulated GPS fix, then no new movement. Suppress subsequent
    // platform-specific stationary callbacks so a new fix cannot hide the transport retry under test.
    await D.addInitScript(() => {
      const geo = navigator.geolocation;
      const nativeWatch = geo.watchPosition.bind(geo);
      Object.defineProperty(geo, 'watchPosition', {configurable: true, value:
        (success: PositionCallback, error?: PositionErrorCallback, options?: PositionOptions) => {
          let delivered = false;
          return nativeWatch(p => {
            if (!delivered) { delivered = true; success(p); }
          }, error, options);
        }
      });
    });
    await signIn(A, 'admin', college.email('admin'));
    const {bus} = await call<{bus: {id: number}}>(A, 'POST', '/api/admin/buses', 201, {code: 'ACK-01', capacity: 20});
    const {route} = await call<{route: {id: number}}>(A, 'POST', '/api/admin/routes', 201, {
      name: 'Receipt test route', stops: ROUTE_A.slice(0, 2).map((p, i) => ({...p, position: i, name: 'Stop ' + i}))
    });
    const {user} = await call<{user: {id: number}}>(A, 'POST', '/api/admin/drivers', 201, {
      fullName: 'Receipt test driver', email: college.email('driver'), password: PASSWORD
    });
    await call(A, 'POST', '/api/admin/assignments', 201, {busId: bus.id, routeId: route.id, driverId: user.id});
    const sampleCount = async () => (await call<{telemetry: {acceptedSamplesLast24h: number}}>(
      A, 'GET', '/api/admin/reports?days=1', 200)).telemetry.acceptedSamplesLast24h;
    const currentBus = async () => {
      const {buses} = await call<{buses: BusLive[]}>(A, 'GET', '/api/admin/fleet', 200);
      expect(buses).toHaveLength(1);
      return buses[0]!;
    };
    expect(await sampleCount()).toBe(0);
    await signIn(D, 'driver', college.email('driver'));
    const first = await nextSend(D);
    await D.getByRole('button', {name: 'Start trip and share location'}).click();
    const sent = await first.request;
    const body = sent.request().postData();
    const url = sent.request().url();
    tripId = Number(telemetry.exec(url)![1]);
    expect(sent.request().postDataJSON()).toMatchObject({seq: 1, source: 'production'});
    const original = await sent.fetch({maxRetries: 0, maxRedirects: 0});
    const originalReceivedAt = performance.now();
    expect(original.status()).toBe(200);
    const ack = await original.json();
    expect(ack.accepted).toBe(true);
    expect(Number.isFinite(Date.parse(ack.acceptedAt))).toBe(true);
    const firstBus = await currentBus();
    expect(firstBus).toMatchObject({tripId, position: {...ROUTE_A[0], receivedAt: ack.acceptedAt}});
    expect(await sampleCount()).toBe(1);
    const delivery = D.locator('.nb-gps-facts dd').filter({hasText: /Awaiting first accepted fix|Last accepted \d+s ago/});
    await expect(delivery).toHaveText('Awaiting first accepted fix');

    // Install the retry interception BEFORE dropping only the ACK, not the original POST. The
    // application, not Playwright, supplies the second request. Never resend the POST via continue().
    const retry = await nextSend(D);
    await sent.abort('failed');
    const resent = await retry.request;
    expect(resent.request().url()).toBe(url);
    expect(resent.request().postData()).toBe(body);
    // Usually the native retry tick already exceeds this. If CI held the original POST in
    // flight, still separate the two real receipts by more than the one-second UI clock.
    await expect.poll(() => performance.now() - originalReceivedAt).toBeGreaterThanOrEqual(3_000);
    const duplicate = await resent.fetch({maxRetries: 0, maxRedirects: 0});
    expect(duplicate.status()).toBe(200);
    const replay = await duplicate.json();
    expect(replay).toMatchObject({accepted: false, reason: 'DUPLICATE', acceptedAt: ack.acceptedAt});
    const receiptAgeMs = Date.parse(replay.serverTime) - Date.parse(replay.acceptedAt);
    expect(receiptAgeMs).toBeGreaterThan(2_000);
    await expect(delivery).toHaveText('Awaiting first accepted fix');
    const releaseAt = await D.evaluate(() => Date.now());
    await resent.fulfill({response: duplicate});
    await expect(delivery).toHaveText(/^Last accepted \d+s ago$/);
    const display = await delivery.evaluate(node => ({
      ageMs: Number(/(\d+)s/.exec(node.textContent ?? '')![1]) * 1_000, now: Date.now()
    }));
    // Compare elapsed time on each clock, not absolute cross-device timestamps. Even a slow
    // assertion cannot turn "just confirmed now" into a pass: its elapsed time is subtracted.
    // The UI clock ticks once per second and rounds to the nearest second.
    expect(display.ageMs - (display.now - releaseAt)).toBeGreaterThanOrEqual(receiptAgeMs - 1_500);
    expect(await sampleCount()).toBe(1);
    expect(await currentBus()).toMatchObject({tripId, version: firstBus.version, position: firstBus.position});
  } finally {
    try {
      if (tripId) await apiCall(D, 'POST', '/api/driver/trips/' + tripId + '/end');
    } finally {
      await Promise.all([driver.context.close(), admin.context.close(), college.close()]);
    }
  }
});
