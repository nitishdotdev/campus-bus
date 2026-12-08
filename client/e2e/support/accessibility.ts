import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * The accessibility scan used by every E2E spec.
 *
 * It runs axe in legacy mode: one axe.run() in the page, instead of the per-frame axe.runPartial recursion
 * (runPartialRecursive). Firefox crashed inside that recursion ("frame.evaluate: Page crashed") on every page
 * with the live map, in CI runs 48025365166 and 48043939781. Legacy mode is the scan axe-playwright documents
 * for this case. It skips cross-origin frames only, and CampusBus renders no iframes, so no scanned content
 * is lost. Callers keep their own tags and assertions. The positive-control spec proves the legacy scan
 * still reports real violations on the sign-in page and on the live map page.
 */
export function accessibilityScan(page: Page): AxeBuilder {
  // Diagnostic matrix only: AXE_MODE=standard runs axe's default per-frame scanner. Unset means legacy mode.
  const scan = new AxeBuilder({ page });
  return process.env.AXE_MODE === 'standard' ? scan : scan.setLegacyMode();
}
