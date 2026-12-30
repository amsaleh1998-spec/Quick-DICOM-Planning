// View headers: the title and its status never run under the view's buttons; a tile too narrow for
// the full title shows a short one (Cross 1, Tang.).
import { type Page } from '@playwright/test';
import { clickView, expect, openDemo, test } from './fixtures';

const headers = (page: Page) =>
  page.evaluate(() => {
    const a = window.app;
    return [a.planAxial, a.pano, ...a.crossViews, a.tang, a.view3d].map((v) => ({ ...v.shownHeader }));
  });

for (const [w, h] of [[1024, 700], [1280, 720], [1440, 900]] as const)
  test(`${w} × ${h}: headers fit their tiles`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await openDemo(page);
    // while the curve is drawn the other tiles are narrow
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    for (const hd of await headers(page)) {
      expect(hd.title.length, JSON.stringify(hd)).toBeGreaterThan(1);
      expect(hd.right, JSON.stringify(hd)).toBeLessThanOrEqual(hd.end);
    }
    // the header's own buttons are not cut either (the panoramic's menu has a short form)
    for (const id of ['btn-pano-menu', 'btn-vr-menu', 'btn-3dview-menu'])
      expect(await page.locator(`#${id}`).evaluate((b) => b.scrollWidth <= b.clientWidth + 1), id).toBe(true);
    for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
    await page.keyboard.press('Enter');
    await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
    for (const hd of await headers(page)) expect(hd.right, JSON.stringify(hd)).toBeLessThanOrEqual(hd.end);
  });

test('a narrow tile gets the short title', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDemo(page); // drawing the curve: the cross-sections are narrow
  await expect.poll(() => page.evaluate(() => window.app.crossViews[0].shownHeader.title)).toBe('Cross 1');
});
