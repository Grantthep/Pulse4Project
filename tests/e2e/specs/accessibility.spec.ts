import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/**
 * axe-core (WCAG 2.0/2.1 A and AA rules) on the public pages, in light and dark themes.
 * Signed-in pages are covered for keyboard and labels by the component tests.
 */
const PAGES = [
  '/',
  '/features',
  '/demo',
  '/pricing',
  '/about',
  '/docs',
  '/faq',
  '/contact',
  '/legal/terms',
  '/legal/privacy',
  '/sign-in',
  '/sign-up',
];

for (const theme of ['light', 'dark'] as const) {
  for (const path of PAGES) {
    test(`a11y ${theme} ${path}`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('cp-theme', t), theme);
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      const summary = results.violations.map(
        (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      );
      expect(summary).toEqual([]);
    });
  }
}

test('marketing pages have one h1, a title and a description', async ({ page }) => {
  for (const path of PAGES.slice(0, 10)) {
    await page.goto(path);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page).toHaveTitle(/CloudPulse/);
    const description = await page.locator('meta[name="description"]').getAttribute('content');
    expect(description?.length ?? 0).toBeGreaterThan(40);
  }
});
