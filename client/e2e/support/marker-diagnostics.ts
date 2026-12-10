import type { Page, TestInfo } from '@playwright/test';

// Temporary diagnostic harness for the administrator bus-marker interaction (zz-integrated-workflow, step 9).
// It runs only inside Playwright tests, records what the browser did, and attaches the record to the test on
// failure. It adds nothing to the product bundle and writes nothing outside the test results directory.

export interface PageErrorLog {
  console: string[];
  pageErrors: string[];
}

/** Collects browser console errors and uncaught page errors for the lifetime of the page. */
export function collectPageErrors(page: Page): PageErrorLog {
  const log: PageErrorLog = { console: [], pageErrors: [] };
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      log.console.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    }
  });
  page.on('pageerror', (error) => {
    log.pageErrors.push(`${error.name}: ${error.message.slice(0, 300)}`);
  });
  return log;
}

/**
 * Installs the in-page recorder. Self-contained on purpose: Playwright serialises this function into the page,
 * so it cannot reference anything defined in this module. Calling it twice on one page is a no-op.
 */
function installRecorder(): void {
  type Ev = { t: number; kind: string } & Record<string, unknown>;
  const w = window as unknown as { __cbDiag?: { events: Ev[]; snapshot: () => unknown } };
  if (w.__cbDiag) return;

  const events: Ev[] = [];
  const t0 = performance.now();
  let nextId = 1;
  const ids = new WeakMap<object, number>();
  const idOf = (node: Element | null): number | null => {
    if (!node) return null;
    let id = ids.get(node);
    if (id === undefined) {
      id = nextId++;
      ids.set(node, id);
    }
    return id;
  };
  const rec = (kind: string, data: Record<string, unknown>): void => {
    events.push({ t: Math.round(performance.now() - t0), kind, ...data });
  };
  const codeOf = (marker: Element | null): string | null => {
    const el = marker?.querySelector('.fleet-code');
    return el ? (el.textContent ?? '').trim() : null;
  };
  const markerOf = (node: Element | null): Element | null => (node ? node.closest('.leaflet-marker-icon') : null);
  const selectedCodes = (): string[] =>
    [...document.querySelectorAll('.fleet-marker.is-selected')].map((el) => codeOf(markerOf(el)) ?? '?');
  const describe = (node: EventTarget | null): Record<string, unknown> | null => {
    if (!(node instanceof Element)) return null;
    const marker = markerOf(node);
    return {
      tag: node.tagName.toLowerCase(),
      cls: (node.getAttribute('class') ?? '').slice(0, 120),
      id: idOf(node),
      inMarker: marker !== null,
      markerId: idOf(marker),
      markerCode: codeOf(marker)
    };
  };
  const overlapping = (x: number, y: number): Record<string, unknown>[] =>
    [...document.querySelectorAll('.leaflet-marker-icon')]
      .filter((m) => {
        const r = m.getBoundingClientRect();
        return m.querySelector('.bus-marker') !== null && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      })
      .map((m) => {
        const r = m.getBoundingClientRect();
        return { markerId: idOf(m), code: codeOf(m), rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) } };
      });
  const geometry = (): Record<string, unknown> => {
    const map = document.querySelector('.fleet-map');
    const r = map ? map.getBoundingClientRect() : null;
    return {
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      innerH: window.innerHeight,
      mapTop: r ? Math.round(r.top) : null,
      mapBottom: r ? Math.round(r.bottom) : null,
      activeElement: describe(document.activeElement)
    };
  };
  // Scroll and focus changes do not mutate the DOM, so they are recorded separately from the mutation observer.
  document.addEventListener(
    'scroll',
    (e: Event) => rec('scroll', { target: e.target === document ? 'document' : describe(e.target), scrollY: Math.round(window.scrollY) }),
    true
  );
  window.addEventListener('resize', () => rec('resize', { innerH: window.innerHeight }));
  document.addEventListener('focusin', (e: Event) => rec('focusin', { target: describe(e.target) }), true);

  // Pointer and click ordering, in the capture phase so it sees events before any handler can stop them.
  for (const type of ['pointerdown', 'pointerup', 'click'] as const) {
    document.addEventListener(
      type,
      (e: Event) => {
        const pe = e as MouseEvent;
        const under = document.elementFromPoint(pe.clientX, pe.clientY);
        rec(`dom-${type}`, {
          x: Math.round(pe.clientX),
          y: Math.round(pe.clientY),
          target: describe(e.target),
          elementFromPoint: describe(under),
          overlapping: overlapping(pe.clientX, pe.clientY),
          selectedBefore: selectedCodes(),
          popupsOpen: document.querySelectorAll('.leaflet-popup').length,
          geometry: geometry()
        });
      },
      true
    );
  }

  // Synchronous call-site capture: any innerHTML write to a marker subtree records the caller's stack at the moment
  // of the write. The stack is the only way to see which code rebuilt the marker's children.
  const innerDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (innerDesc?.set && innerDesc.get) {
    const originalGet = innerDesc.get;
    const originalSet = innerDesc.set;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      enumerable: innerDesc.enumerable,
      get: originalGet,
      set: function setInnerHtmlRecorded(this: Element, value: string) {
        const marker = markerOf(this) ?? (this.matches('.leaflet-marker-icon') ? this : null);
        if (marker) {
          rec('inner-html-write', {
            markerId: idOf(marker),
            code: codeOf(marker),
            writerId: idOf(this),
            writerClass: (this.getAttribute('class') ?? '').slice(0, 80),
            childrenBefore: this.childNodes.length,
            bodyBefore: idOf(marker.querySelector('.fleet-marker')),
            stack: (new Error().stack ?? '').split('\n').slice(2, 10).map((s) => s.trim().slice(0, 180))
          });
        }
        originalSet.call(this, value);
      }
    });
  }

  // Structural and visual changes: marker add/remove, popup add/remove, selection class flips, moves, viewport.
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList' && m.target instanceof Element) {
        const within = markerOf(m.target) ?? (m.target.matches('.leaflet-marker-icon') ? m.target : null);
        if (within) {
          const summary = (node: Node): string =>
            node instanceof Element ? `${node.tagName.toLowerCase()}.${(node.getAttribute('class') ?? '').split(' ')[0]}#${idOf(node)}` : node.nodeName;
          if (m.removedNodes.length > 0) {
            rec('marker-part-removed', { markerId: idOf(within), code: codeOf(within), parentId: idOf(m.target), removed: [...m.removedNodes].map(summary) });
          }
          if (m.addedNodes.length > 0) {
            rec('marker-part-added', { markerId: idOf(within), code: codeOf(within), parentId: idOf(m.target), added: [...m.addedNodes].map(summary) });
          }
        }
      }
      if (m.type === 'childList') {
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches('.leaflet-marker-icon') || node.querySelector('.leaflet-marker-icon')) {
            const marker = node.matches('.leaflet-marker-icon') ? node : node.querySelector('.leaflet-marker-icon');
            rec('marker-added', { markerId: idOf(marker), code: codeOf(marker) });
          }
          if (node.matches('.leaflet-popup')) {
            rec('popup-added', { text: (node.textContent ?? '').slice(0, 80), selectedAtAdd: selectedCodes() });
          }
        }
        for (const node of m.removedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches('.leaflet-marker-icon')) {
            rec('marker-removed', { markerId: idOf(node), code: codeOf(node) });
          }
          if (node.matches('.leaflet-popup')) {
            rec('popup-removed', { selectedAtRemove: selectedCodes() });
          }
        }
      } else if (m.type === 'attributes' && m.target instanceof Element) {
        const target = m.target;
        if (target.matches('.fleet-marker') && m.attributeName === 'class') {
          rec('selection-class', { markerId: idOf(target), code: codeOf(markerOf(target)), selected: target.classList.contains('is-selected') });
        } else if (target.matches('.leaflet-marker-icon') && m.attributeName === 'style') {
          rec('marker-moved', { markerId: idOf(target), code: codeOf(target), style: (target.getAttribute('style') ?? '').slice(0, 120) });
        } else if (target.matches('.leaflet-map-pane') && m.attributeName === 'style') {
          rec('viewport', { style: (target.getAttribute('style') ?? '').slice(0, 160) });
        }
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style'],
    attributeOldValue: false
  });

  const snapshot = (): unknown => ({
    capturedAtMs: Math.round(performance.now() - t0),
    selected: selectedCodes(),
    popups: [...document.querySelectorAll('.leaflet-popup')].map((p) => (p.textContent ?? '').slice(0, 160)),
    markers: [...document.querySelectorAll('.leaflet-marker-icon')].map((m) => ({
      markerId: idOf(m),
      code: codeOf(m),
      bodyId: idOf(m.querySelector('.fleet-marker')),
      style: (m.getAttribute('style') ?? '').slice(0, 120),
      rect: (() => {
        const r = m.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      })()
    })),
    events
  });
  w.__cbDiag = { events, snapshot };
}

/** Installs the recorder on the page. Call it immediately before the interaction under diagnosis. */
export async function installMarkerDiagnostics(page: Page): Promise<void> {
  await page.evaluate(installRecorder);
}

/**
 * Runs the body. If it fails, attaches the in-page record and the console and page errors to the test, then
 * rethrows the original error. The assertion itself is unchanged; this only adds evidence on failure.
 */
export async function withMarkerDiagnostics<T>(page: Page, testInfo: TestInfo, label: string, errors: PageErrorLog, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    const snapshot = await page
      .evaluate(() => (window as unknown as { __cbDiag?: { snapshot: () => unknown } }).__cbDiag?.snapshot() ?? null)
      .catch((reason: unknown) => `snapshot unavailable: ${String(reason)}`);
    const record = JSON.stringify({ label, snapshot, consoleErrors: errors.console, pageErrors: errors.pageErrors }, null, 2);
    await testInfo.attach(`${label}-marker-diagnostics.json`, { body: record, contentType: 'application/json' });
    // Also printed to the test output, so the record is readable in the CI job log without the uploaded artifact.
    console.log(`[marker-diagnostics:${label}:begin]\n${record.slice(0, 400_000)}\n[marker-diagnostics:${label}:end]`);
    throw error;
  }
}
