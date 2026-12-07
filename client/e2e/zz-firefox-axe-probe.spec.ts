import { AxeBuilder } from '@axe-core/playwright';
import { test } from './support/test';

// TEMPORARY diagnostic for the Firefox axe crash. Removed once the cause is fixed. Logs whether the page survives each rule set.
const variants: Array<[string, (b: AxeBuilder) => AxeBuilder]> = [
  ['onlyColorContrast', (b) => b.withRules(['color-contrast'])],
  ['withoutColorContrast', (b) => b.disableRules(['color-contrast'])],
  ['onlyStructure', (b) => b.withRules(['region', 'landmark-one-main', 'page-has-heading-one', 'label', 'button-name', 'link-name'])]
];

for (const [name, configure] of variants) {
  test(`probe axe on sign-in: ${name}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'firefox', 'Firefox only');
    await page.goto('/signin?role=admin');
    await page.getByRole('button', { name: 'Sign in' }).waitFor();
    try {
      const r = await configure(new AxeBuilder({ page })).analyze();
      console.log(`PROBE ${name}: survived violations=${r.violations.length}`);
    } catch (error) {
      console.log(`PROBE ${name}: THREW ${(error as Error).message.slice(0, 160)}`);
    }
  });
}
