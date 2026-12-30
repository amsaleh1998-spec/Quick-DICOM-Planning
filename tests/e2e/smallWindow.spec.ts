// Small windows (down to 1024 × 700): the top bar stays one row and everything in it is reachable
// (what does not fit is in its More menu), the Objects list starts hidden, ② Plan gets a simpler
// layout, and the 3D view's rendering menu can be opened.
import { type Page } from '@playwright/test';
import { clickView, expect, openDemo, test } from './fixtures';

const inWindow = (page: Page, sel: string) =>
  page.locator(sel).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
  });

for (const [w, h] of [[1024, 700], [1180, 760]] as const)
  test(`${w} × ${h}: everything reachable`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await openDemo(page);
    for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
    await page.keyboard.press('Enter');
    // the page is no wider than the window, the bar one row
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    expect(await page.locator('#toolbar').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(60);
    for (const sel of ['#btn-help', '#btn-settings', '#btn-open-menu', '[data-mode="plan"]']) expect(await inWindow(page, sel), sel).toBe(true);
    // window / level: in the bar, or in the More menu
    if (await page.locator('#btn-more').isVisible()) {
      await page.click('#btn-more');
      await expect(page.locator('#pop-more #ww')).toBeVisible();
      await page.fill('#ww', '2000');
      await page.dispatchEvent('#ww', 'input');
      expect(await page.evaluate(() => window.app.wl.width)).toBe(2000);
      await page.keyboard.press('Escape');
    } else await expect(page.locator('#toolbar #ww')).toBeVisible();
    // the Objects list starts hidden below 1280 px – the views get the room – and can be shown
    await expect(page.locator('#objects')).toHaveClass(/collapsed/);
    await page.click('#obj-toggle');
    await expect(page.locator('#objects')).not.toHaveClass(/collapsed/);
    expect(await inWindow(page, '#obj-toggle')).toBe(true);
    await page.click('#obj-toggle');
    // every view has room; the 3D view's rendering menu opens
    for (const v of ['planAxial', 'pano', 'view3d']) expect(await page.evaluate((v) => window.app[v].el.offsetWidth, v), v).toBeGreaterThan(200);
    for (const v of ['tang', 'crossViews.0']) expect(await page.evaluate((v) => v.split('.').reduce((o, k) => o[k], window.app).el.offsetWidth, v), v).toBeGreaterThan(110);
    expect(await inWindow(page, '#btn-vr-menu')).toBe(true);
    await page.click('#btn-vr-menu');
    await expect(page.locator('#pop-vr')).toBeVisible();
  });

test('wide again: the bar takes its items back, the Objects list its own setting', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await openDemo(page);
  await expect(page.locator('#btn-more')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('#btn-more')).toBeHidden();
  await expect(page.locator('#toolbar #ww')).toBeVisible();
  await expect(page.locator('#objects')).not.toHaveClass(/collapsed/);
});
