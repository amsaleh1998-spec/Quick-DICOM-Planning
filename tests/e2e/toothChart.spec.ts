// The Waxup panel's tooth chart: both arches from occlusal, as in the Implants panel, with click
// targets comfortably large; a click adds a tooth, a second selects it, a third removes it.
import { clickView, expect, openDemo, test } from './fixtures';

test('waxup tooth chart: large targets; add, select, remove', async ({ page }) => {
  test.setTimeout(120_000);
  await openDemo(page);
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('[data-panel="waxup"]');
  await expect(page.locator('#wax-chart .tooth')).toHaveCount(32);
  // every target at least 15 px along the arch (the incisors; the molars about 22) and 36 across it –
  // the old chart's cells were 13 × 20:
  // the hit ellipse's own axes, in screen pixels
  const sizes = await page.locator('#wax-chart .tooth .hit').evaluateAll((els) =>
    els.map((e) => {
      const k = (e as SVGGraphicsElement).ownerSVGElement!.getScreenCTM()!.a; // (the chart's scale, not the ellipse's turn)
      const el = e as SVGEllipseElement;
      return [2 * el.rx.baseVal.value * k, 2 * el.ry.baseVal.value * k];
    }),
  );
  expect(Math.min(...sizes.map((s) => s[0]))).toBeGreaterThanOrEqual(15);
  expect(Math.min(...sizes.map((s) => s[1]))).toBeGreaterThanOrEqual(36);
  // the same arch drawing as the Implants panel's chart
  await expect(page.locator('#wax-chart svg circle')).toHaveCount(32);

  await page.click('#wax-chart [data-tooth="11"]');
  await expect.poll(() => page.evaluate(() => !!window.app.wax.model.tooth(11)), { timeout: 20_000 }).toBe(true);
  await expect(page.locator('#wax-chart [data-tooth="11"]')).toHaveClass(/sel|on/);
  await page.click('#wax-chart [data-tooth="36"]');
  await expect.poll(() => page.evaluate(() => !!window.app.wax.model.tooth(36)), { timeout: 20_000 }).toBe(true);
  // a click on a present tooth selects it, another removes it
  await page.click('#wax-chart [data-tooth="11"]');
  expect(await page.evaluate(() => window.app.wax.selected)).toBe(11);
  await expect(page.locator('#wax-chart [data-tooth="11"]')).toHaveClass(/sel/);
  await page.click('#wax-chart [data-tooth="11"]');
  await expect.poll(() => page.evaluate(() => !!window.app.wax.model.tooth(11))).toBe(false);
});
