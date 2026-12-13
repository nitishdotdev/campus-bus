import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { expect } from './test';
import { DENY_GEOLOCATION, REBASE_FIX_TIMESTAMPS, isChromium } from './gps';
import { clientContextOptions } from './client';

/** Demo password for the seeded demo accounts. Development data only. */
export const PASSWORD = 'demo-password-change-me';

/** Placeholder demo coordinates on the seeded route R-1, in order (Main Gate, Hostel Block, Library, ...). */
export const ROUTE_A = [
  { lat: 28.6692, lng: 77.4538 },
  { lat: 28.6712, lng: 77.4571 },
  { lat: 28.6735, lng: 77.4602 },
  { lat: 28.6758, lng: 77.4636 }
];

export type Geo = { lat: number; lng: number };
export const geo = (p: Geo) => ({ latitude: p.lat, longitude: p.lng, accuracy: 6 });

/** Inserts intermediate points so consecutive fixes stay under the server's plausibility ceiling. */
export function densify(points: Geo[], stepM = 90): Geo[] {
  const out: Geo[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dy = (b.lat - a.lat) * 111_320;
    const dx = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / stepM));
    for (let k = 0; k < n; k++) out.push({ lat: a.lat + ((b.lat - a.lat) * k) / n, lng: a.lng + ((b.lng - a.lng) * k) / n });
  }
  out.push(points[points.length - 1]!);
  return out;
}

export async function signIn(page: Page, role: 'driver' | 'student' | 'admin', email: string): Promise<void> {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

export interface Session {
  context: BrowserContext;
  page: Page;
}

/** A fresh browser context with its own client address. Driver contexts get simulated GPS starting at Main Gate. */
export async function newSession(browser: Browser, opts: { geo?: boolean; start?: Geo } = {}): Promise<Session> {
  const context = await browser.newContext({
    ...clientContextOptions(),
    ...(opts.geo ? { permissions: ['geolocation'], geolocation: geo(opts.start ?? ROUTE_A[0]!) } : {}),
    viewport: { width: 1280, height: 860 }
  } as Parameters<Browser['newContext']>[0]);
  const page = await context.newPage();
  if (opts.geo && !isChromium(browser)) await page.addInitScript(REBASE_FIX_TIMESTAMPS);
  return { context, page };
}

/** A context whose geolocation is denied. Used for the permission-denied state. */
export async function newDeniedSession(browser: Browser): Promise<Session> {
  const context = await browser.newContext({ ...clientContextOptions(), viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  if (!isChromium(browser)) await page.addInitScript(DENY_GEOLOCATION);
  return { context, page };
}

/**
 * Calls the API from inside a signed-in page, so the session cookie, Origin and CSRF token are the page's own.
 * The admin-side changes in the workflow use this, because they are the same calls the admin screens make.
 */
export async function apiCall(page: Page, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const me = await (await fetch('/api/auth/me', { credentials: 'same-origin' })).json();
      const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body }
  ) as Promise<{ status: number; json: unknown }>;
}

/** The marker for a bus on a Leaflet map. Its style changes as the bus moves, so this shows movement. */
export function busMarker(page: Page, code: string): Locator {
  return page.locator('.leaflet-marker-icon', { has: page.locator('.bus-marker', { hasText: code }) });
}

export async function markerTransform(page: Page, code: string): Promise<string | null> {
  const marker = busMarker(page, code);
  await expect(marker).toHaveCount(1, { timeout: 20_000 });
  return marker.getAttribute('style');
}

export async function busBadge(page: Page, code: string): Promise<string> {
  const row = page.locator('.bus-row', { hasText: code });
  return (await row.locator('.badge').textContent())?.trim() ?? '';
}

/** Change the browser GPS position, then wait for this exact fix to reach the real backend. */
export async function sendGpsFix(driver: Session, point: Geo): Promise<{ accepted: boolean; nextStopIndex: number }> {
  const [response] = await Promise.all([
    driver.page.waitForResponse((candidate) => {
      const request = candidate.request();
      if (request.method() !== 'POST' || !/^\/api\/driver\/trips\/\d+\/telemetry$/.test(new URL(request.url()).pathname)) return false;
      const body = request.postDataJSON() as Partial<Geo> | null;
      return body?.lat !== undefined && body.lng !== undefined
        && Math.abs(body.lat - point.lat) < 1e-7 && Math.abs(body.lng - point.lng) < 1e-7;
    }, { timeout: 15_000 }),
    driver.context.setGeolocation(geo(point))
  ]);
  expect(response.ok(), 'the backend accepted the telemetry HTTP request').toBe(true);
  const result = await response.json() as { accepted: boolean; nextStopIndex: number };
  expect(result.accepted, 'the server accepted this new browser GPS fix').toBe(true);
  return result;
}

/** Keep sending real fixes in the geofence until the backend reports that dwell advanced the cursor. */
export async function holdAtStop(driver: Session, stop: Geo, nextStopIndex: number): Promise<void> {
  const nudged = { lat: stop.lat + 0.00007, lng: stop.lng };
  await driver.page.bringToFront();
  for (let step = 0; step < 4; step++) {
    const point = step % 2 === 0 ? nudged : stop;
    const result = await sendGpsFix(driver, point);
    if (result.nextStopIndex >= nextStopIndex) {
      expect(result.nextStopIndex).toBe(nextStopIndex);
      return;
    }
  }
  throw new Error(`The server did not reach stop cursor ${nextStopIndex} after four accepted fixes in the geofence.`);
}

/** End Trip opens a confirmation dialog. The first End Trip control is the dashboard's. */
export async function confirmEndTrip(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'End Trip' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm end trip' }).click();
}

/** Drawn route lines on a Leaflet map: the schematic polyline on a student or driver map, and per-route colours on the fleet map. */
export function drawnRoutes(page: Page): Locator {
  return page.locator('.leaflet-overlay-pane path.map-route-schematic, .leaflet-overlay-pane path.fleet-route');
}
