import { randomUUID } from 'node:crypto';
import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { enterVerifiedStop } from './support/routeBuilder';
import { apiCall, newSession, signIn } from './support/trip';

const start = { lat: 28.655, lng: 77.415 };
const middle = { lat: 28.660, lng: 77.420 };
const end = { lat: 28.665, lng: 77.428 };

test.beforeEach(async ({ page }) => {
  await signIn(page, 'admin', 'admin@campusbus.test');
  await page.goto('/admin/routes');
  await page.getByText('Create a route', { exact: true }).click();
});

test('choose a place explicitly, add a surveyed stop, preview a road and persist the ordered route with its generated code', async ({ page }) => {
  const name = `Builder ${randomUUID().slice(0, 8)}`;
  const form = page.getByRole('form', { name: 'Create route' });
  const origin = form.getByRole('group', { name: 'Starting point' });
  let lookups = 0;
  await page.route('**/api/admin/route-builder/geocode', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ query: 'Library' });
    lookups++;
    return route.fulfill({ json: { matches: [
      { label: 'Library, North Gate', ...start }, { label: 'Library, West Gate', lat: 28.7, lng: 77.5 }
    ] } });
  });
  await form.getByLabel('Route name').fill(name);
  await origin.getByLabel('Stop name or place').fill('Library');
  expect(lookups).toBe(0);
  await origin.getByRole('button', { name: 'Find places' }).click();
  await expect(origin.getByRole('button', { name: /Library, West Gate/ })).toBeVisible();
  await expect(origin.getByText(/^Selected:/)).toHaveCount(0);
  await origin.getByRole('button', { name: /Library, North Gate/ }).focus();
  await page.keyboard.press('Enter');
  await expect(origin.getByText(/^Selected: Library, North Gate/)).toBeVisible();
  expect(lookups).toBe(1);
  await form.getByRole('button', { name: 'Add intermediate stop' }).click();
  await enterVerifiedStop(page, 'Intermediate stop 1', 'Canteen', String(middle.lat), String(middle.lng));
  await enterVerifiedStop(page, 'Ending point', 'Depot', String(end.lat), String(end.lng));
  const ordered = [
    { position: 0, name: 'Library', ...start }, { position: 1, name: 'Canteen', ...middle }, { position: 2, name: 'Depot', ...end }
  ];
  let previews = 0;
  await page.route('**/api/admin/route-builder/preview', (route) => {
    expect(route.request().postDataJSON()).toEqual({ stops: ordered });
    previews++;
    return route.fulfill({ json: { geometry: [start, { lat: 28.656, lng: 77.417 }, middle, end], distanceM: 2200, durationS: 480 } });
  });
  await expect(form.locator('.map-route-schematic')).toHaveCount(1);
  await form.getByRole('button', { name: 'Preview road route' }).click();
  await expect(form.getByText(/Road preview: 2.2 km · about 8 min/)).toBeVisible();
  await expect(form.locator('.map-route-road')).toHaveCount(1);
  await expect(form.locator('.map-route-schematic')).toHaveCount(0);
  // Editing even just the stop name must remove the earlier preview and estimate immediately.
  await form.getByRole('group', { name: 'Ending point' }).getByLabel('Stop name or place').fill('Depot entrance');
  await expect(form.locator('.map-route-road')).toHaveCount(0);
  await expect(form.getByText(/about 8 min/)).toHaveCount(0);
  await expect(form.locator('.map-route-schematic')).toHaveCount(1);
  expect(previews).toBe(1);
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/admin/routes') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Create route' }).click();
  const response = await posted;
  expect(response.status()).toBe(201);
  const saved = (await response.json()).route;
  expect(saved.code).toEqual(expect.stringMatching(/\S/));
  expect(saved.stops.map((s: {name: string}) => s.name)).toEqual(['Library', 'Canteen', 'Depot entrance']);
  expect(saved.stops.map((s: {lat: number; lng: number}) => [s.lat, s.lng])).toEqual([[start.lat, start.lng], [middle.lat, middle.lng], [end.lat, end.lng]]);
  await expect(page.getByRole('heading', { name: `Edit ${name}` })).toBeFocused();
  await page.reload();
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  await expect(page.getByLabel('Stop 2 name', { exact: true })).toHaveValue('Canteen');
  // Reordering must retain database stop IDs, not silently invalidate a rider's boarding-stop reference.
  await page.getByRole('button', { name: 'Move stop 2 up' }).click();
  const reordered = page.waitForResponse((r) => r.url().endsWith(`/routes/${saved.id}/stops`) && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save stops' }).click();
  const reorderedResponse = await reordered;
  expect(reorderedResponse.status()).toBe(200);
  expect((await reorderedResponse.json()).route.stops.map((s: { id: number }) => s.id)).toEqual([saved.stops[1].id, saved.stops[0].id, saved.stops[2].id]);
});

test('opt-in searches completed stop names on blur and only plots confirmed locations', async ({ page }) => {
  const form = page.getByRole('form', { name: 'Create route' });
  const origin = form.getByRole('group', { name: 'Starting point' });
  const field = origin.getByLabel('Stop name or place');
  const requests: string[] = [];
  await page.route('**/api/admin/route-builder/geocode', (route) => {
    const { query } = route.request().postDataJSON() as { query: string };
    requests.push(query);
    if (query === 'Depot') return route.abort('connectionreset');
    return route.fulfill({ json: { matches: [
      { label: 'Main Gate, East Entrance', ...start },
      { label: 'Main Gate, West Entrance', ...end }
    ] } });
  });
  await field.fill('Not shared');
  await field.press('Tab');
  expect(requests).toEqual([]);
  const autoLookup = form.getByRole('checkbox', { name: 'Search places automatically' });
  await autoLookup.check();
  await field.fill('Main Gate');
  expect(requests).toEqual([]);
  // Go past the in-field controls by focusing the next stop rather than pressing Find places.
  const destination = form.getByRole('group', { name: 'Ending point' }).getByLabel('Stop name or place');
  await destination.focus();
  await expect(origin.getByRole('button', { name: /East Entrance/ })).toBeVisible();
  expect(requests).toEqual(['Main Gate']);
  await expect(form.locator('.leaflet-container')).toHaveCount(0);
  await origin.getByRole('button', { name: /East Entrance/ }).click();
  await expect(origin.getByText(/^Selected: Main Gate, East Entrance/)).toBeVisible();
  const startPin = form.locator('.route-pin-start');
  await expect(startPin).toHaveCount(1);
  await expect(startPin).toBeVisible();
  await expect(startPin).toHaveAttribute('title', '1. Main Gate');
  await expect(form.locator('.leaflet-overlay-pane svg path')).toHaveCount(0);
  await destination.fill('Depot');
  await field.focus();
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(form.getByRole('alert')).toContainText('Could not reach CampusBus');
  await expect(form.getByRole('alert')).not.toContainText('offline');
  await destination.focus();
  await field.focus();
  expect(requests).toEqual(['Main Gate', 'Depot']);
  await expect(startPin).toHaveCount(1);
  await expect(startPin).toBeVisible();
  await expect(form.locator('.route-pin-end')).toHaveCount(0);
  await expect(form.locator('.leaflet-overlay-pane svg path')).toHaveCount(0);
  await destination.fill('Withheld after opt-out');
  // Focus leaves the stop before the checkbox change event. This must not disclose the draft.
  await autoLookup.uncheck();
  await destination.focus();
  await field.focus();
  await origin.getByRole('button', { name: 'Find places' }).click();
  await expect(origin.getByRole('button', { name: /East Entrance/ })).toBeVisible();
  expect(requests).toEqual(['Main Gate', 'Depot', 'Main Gate']);
});

test('saved route editor resolves a new stop without applying a stale result after reordering', async ({ page }) => {
  const name = `Editor ${randomUUID().slice(0, 8)}`;
  const created = await apiCall(page, 'POST', '/api/admin/routes', {
    name, stops: [{ position: 0, name: 'North Gate', ...start }, { position: 1, name: 'Depot', ...end }]
  });
  expect(created.status).toBe(201);
  const route = (created.json as { route: { id: number; stops: { id: number }[] } }).route;
  await page.reload();
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  const section = page.getByRole('region', { name: `Edit ${name}` });
  const row = (n: number) => section.getByRole('group', { name: `Stop ${n}`, exact: true });
  await section.getByRole('button', { name: 'Add stop', exact: true }).click();
  await row(3).getByRole('textbox', { name: 'Stop 3 name' }).fill('Workshop');

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let attempts = 0;
  await page.route('**/api/admin/route-builder/geocode', async (request) => {
    expect(request.request().postDataJSON()).toEqual({ query: 'Workshop' });
    const attempt = ++attempts;
    if (attempt === 1) await gate;
    await request.fulfill({ json: { matches: [{
      label: attempt === 1 ? 'Old Workshop' : 'Workshop Entrance', ...middle
    }] } });
  });

  try {
    await row(3).getByRole('button', { name: 'Find places' }).click();
    await expect.poll(() => attempts).toBe(1);
    await row(3).getByRole('button', { name: 'Move stop 3 up' }).click();
    await expect(row(2).getByRole('textbox', { name: 'Stop 2 name' })).toHaveValue('Workshop');
    release();
    await row(2).getByRole('button', { name: 'Find places' }).click();
    await expect(row(2).getByRole('button', { name: /Workshop Entrance/ })).toBeVisible();
    await expect(section.getByRole('button', { name: /Old Workshop/ })).toHaveCount(0);
    await expect(row(2).getByLabel('Latitude')).toHaveValue('');
    // A reordered but unconfirmed stop must leave a gap in the numbered map pins.
    const pins = section.locator('.route-pin');
    await expect(pins).toHaveCount(2);
    await expect(pins).toHaveText(['1', '3']);
    await expect(pins.first()).toHaveAttribute('title', '1. North Gate');
    await expect(pins.last()).toHaveAttribute('title', '3. Depot');
    await expect(section.locator('.map-route-schematic')).toHaveCount(0);
    await row(2).getByRole('button', { name: /Workshop Entrance/ }).click();
    await expect(row(2).getByRole('textbox', { name: 'Stop 2 name' })).toBeFocused();
    await expect(row(2).getByLabel('Latitude')).toHaveValue(String(middle.lat));
    await expect(row(2).getByLabel('Longitude')).toHaveValue(String(middle.lng));
    await expect(pins).toHaveCount(3);
    await expect(pins).toHaveText(['1', '2', '3']);
    await expect(pins.nth(1)).toHaveAttribute('title', '2. Workshop');
    await expect(pins.nth(1)).toBeVisible();
    await expect(section.locator('.map-route-schematic')).toHaveCount(1);
    await expect(section.getByText(/Unsaved route changes/)).toBeVisible();
    await row(2).getByRole('button', { name: 'Find places' }).click();
    const candidate = row(2).getByRole('button', { name: /Workshop Entrance/ });
    await expect(candidate).toBeEnabled();
    let allowSave!: () => void;
    const saveGate = new Promise<void>((resolve) => { allowSave = resolve; });
    await page.route(`**/api/admin/routes/${route.id}/stops`, async (request) => {
      await saveGate;
      await request.continue();
    });
    const stored = page.waitForResponse((response) => response.url().endsWith(`/routes/${route.id}/stops`) && response.request().method() === 'PUT');
    try {
      await section.getByRole('button', { name: 'Save stops' }).click();
      await expect(candidate).toBeDisabled();
    } finally { allowSave(); }
    const response = await stored;
    expect(response.status()).toBe(200);
    const saved = (await response.json()).route.stops;
    expect(saved.map((stop: { name: string }) => stop.name)).toEqual(['North Gate', 'Workshop', 'Depot']);
    expect(saved[0].id).toBe(route.stops[0]!.id);
    expect(saved[1]).toMatchObject(middle);
    expect(saved[2].id).toBe(route.stops[1]!.id);
  } finally { release(); }
});

test('provider failure and missing coordinates never look like a road route; mobile manual fallback is usable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const form = page.getByRole('form', { name: 'Create route' });
  const first = form.getByRole('group', { name: 'Starting point' });
  const last = form.getByRole('group', { name: 'Ending point' });
  await page.route('**/api/admin/route-builder/geocode', (r) => r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Test provider unavailable.' } } }));
  await first.getByLabel('Stop name or place').fill('North Gate');
  await first.getByRole('button', { name: 'Find places' }).click();
  await expect(first.getByRole('alert')).toContainText('Enter verified coordinates');
  await enterVerifiedStop(page, 'Starting point', 'North Gate', '28.66', '77.44');
  await enterVerifiedStop(page, 'Ending point', 'South Gate', '28.65', '77.44');
  await form.getByRole('button', { name: 'Add intermediate stop' }).click();
  await expect(form.getByRole('button', { name: 'Preview road route' })).toBeDisabled();
  await expect(form.locator('.map-route-schematic')).toHaveCount(0);
  await expect(form.getByText(/No connecting line/)).toBeVisible();
  await form.getByRole('button', { name: 'Remove intermediate stop 1' }).click();
  await page.route('**/api/admin/route-builder/preview', (r) => r.fulfill({ json: { geometry: [], distanceM: 0, durationS: 0 } }));
  await form.getByRole('button', { name: 'Preview road route' }).click();
  await expect(form.getByText(/Road preview unavailable/)).toBeVisible();
  await expect(form.locator('.map-route-schematic')).toHaveCount(1);
  await expect(form.locator('.map-route-road')).toHaveCount(0);
  await expect(last.getByLabel('Latitude', { exact: true })).toHaveValue('28.65');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const scan = await accessibilityScan(page).include('#new-route').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(scan.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  await form.getByLabel('Route name').fill(`Fallback ${randomUUID().slice(0, 8)}`);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/admin/routes') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Create route' }).click();
  expect((await saved).status()).toBe(201);
});

test('changing a selected place clears its coordinates; an old lookup cannot replace a new query', async ({ page }) => {
  const form = page.getByRole('form', { name: 'Create route' });
  const first = form.getByRole('group', { name: 'Starting point' });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/admin/route-builder/geocode', async (route) => {
    const { query } = route.request().postDataJSON();
    if (query === 'Old place') await gate;
    await route.fulfill({ json: { matches: [{ label: `${query} match`, ...start }] } });
  });
  try {
    await first.getByLabel('Stop name or place').fill('Old place');
    const inflight = page.waitForRequest((r) => r.url().endsWith('/route-builder/geocode'));
    await first.getByRole('button', { name: 'Find places' }).click();
    await inflight;
    await first.getByLabel('Stop name or place').fill('New place');
    await first.getByRole('button', { name: 'Find places' }).click();
    await first.getByRole('button', { name: /New place match/ }).click();
    release();
    await expect(first.getByText(/^Selected: New place match/)).toBeVisible();
    await expect(first.getByRole('button', { name: /Old place match/ })).toHaveCount(0);
    await first.getByLabel('Stop name or place').fill('Different location');
    await first.getByRole('button', { name: 'Enter verified coordinates' }).click();
    await expect(first.getByLabel('Latitude', { exact: true })).toHaveValue('');
    await expect(first.getByLabel('Longitude', { exact: true })).toHaveValue('');
  } finally { release(); }
});

test('reorder intermediate stops by keyboard without moving endpoints or restoring a stale in-flight road estimate', async ({ page }) => {
  const form = page.getByRole('form', { name: 'Create route' });
  await enterVerifiedStop(page, 'Starting point', 'Start', '28.655', '77.415');
  await enterVerifiedStop(page, 'Ending point', 'Finish', '28.655', '77.415');
  await expect(form.getByText('Choose at least two distinct stop locations.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Preview road route' })).toBeDisabled();
  await form.getByRole('group', { name: 'Ending point' }).getByLabel('Longitude').fill('77.428');
  for (const [i, name] of ['Market', 'Workshop'].entries()) {
    await form.getByRole('button', { name: 'Add intermediate stop' }).click();
    await enterVerifiedStop(page, `Intermediate stop ${i + 1}`, name, `28.66${i}`, '77.42');
  }
  await expect(form.getByRole('button', { name: 'Move intermediate stop 1 up' })).toBeDisabled();
  await expect(form.getByRole('button', { name: 'Move intermediate stop 2 down' })).toBeDisabled();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let capture!: () => void;
  const intercepted = new Promise<void>((resolve) => { capture = resolve; });
  await page.route('**/api/admin/route-builder/preview', async (r) => {
    expect(r.request().postDataJSON().stops.map((s: {name: string}) => s.name)).toEqual(['Start', 'Market', 'Workshop', 'Finish']);
    capture(); await gate;
    await r.fulfill({ json: { geometry: [start, middle, end], distanceM: 9999, durationS: 1800 } });
  });
  try {
    await form.getByRole('button', { name: 'Preview road route' }).click();
    await intercepted;
    await form.getByRole('button', { name: 'Move intermediate stop 1 down' }).focus();
    await page.keyboard.press('Enter');
    await expect(form.getByRole('group', { name: 'Intermediate stop 1' }).getByLabel('Stop name or place')).toHaveValue('Workshop');
    await expect(form.getByRole('group', { name: 'Intermediate stop 2' }).getByLabel('Stop name or place')).toHaveValue('Market');
    await expect(form.getByRole('group', { name: 'Starting point' }).getByLabel('Stop name or place')).toHaveValue('Start');
    await expect(form.getByRole('group', { name: 'Ending point' }).getByLabel('Stop name or place')).toHaveValue('Finish');
    release();
    await expect(form.getByText(/Schematic only/)).toBeVisible();
    await expect(form.locator('.map-route-road')).toHaveCount(0);
    await expect(form.getByText(/about 30 min/)).toHaveCount(0);
  } finally { release(); }
});


test('an unserved new route does not replace a student’s available default route', async ({ page, browser }) => {
  const name = `Unserved ${randomUUID().slice(0, 8)}`;
  // A legacy route code that sorts before the seeded routes makes the ordering regression deterministic.
  const created = await apiCall(page, 'POST', '/api/admin/routes', { code: `A-${randomUUID().slice(0, 8)}`, name });
  expect(created.status).toBe(201);
  const routeId = (created.json as { route: { id: number } }).route.id;
  const student = await newSession(browser);
  try {
    await signIn(student.page, 'student', 'student@campusbus.test');
    await expect(student.page.getByRole('button', { name: 'Track CB-01' })).toBeVisible();
    await expect(student.page.getByText('Select a bus to start tracking')).toBeVisible();
    // An explicitly selected route still wins, even when nobody serves it yet.
    await student.page.goto(`/student?route=${routeId}`);
    await expect(student.page.getByRole('button', { name: 'Track CB-01' })).toHaveCount(0);
    await expect(student.page.locator('#live-panel').getByRole('combobox', { name: 'Route', exact: true })).toHaveValue(String(routeId));
  } finally { await student.context.close(); }
});
