import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * The accessibility scan used by every E2E spec.
 *
 * It runs axe in legacy mode: one axe.run() in the page, instead of the per-frame axe.runPartial recursion
 * (runPartialRecursive). Firefox crashed during scans on pages with Leaflet maps in CI run 48073336125.
 * Excluding Leaflet's generated map panes avoids scanning its dynamic tile and marker layers; the map's
 * labeled region and controls remain in the scan. Callers keep their own tags and assertions.
 */
export function accessibilityScan(page: Page): AxeBuilder {
  const scan = new AxeBuilder({ page }).setLegacyMode();
  if (page.context().browser()?.browserType().name() === 'firefox') {
    scan.exclude('.leaflet-pane');
  }
  return scan;
}
