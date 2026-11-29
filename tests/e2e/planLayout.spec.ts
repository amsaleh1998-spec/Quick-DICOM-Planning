// ② Plan's tiles are resized with dividers between them: dragged, remembered, and put back with a
// double-click. The tangential view starts wider than each cross-section, the 3D view at a quarter of
// the bottom row.
import { type Page } from '@playwright/test';
import { clickView, expect, openDemo, test } from './fixtures';

const width = (page: Page, v: string) => page.evaluate((v) => window.app[v].el.offsetWidth as number, v);
const height = (page: Page, v: string) => page.evaluate((v) => window.app[v].el.offsetHeight as number, v);
const box = async (page: Page, w: string) => (await page.locator(`[data-divider="${w}"]`).boundingBox())!;

async function drag(page: Page, w: string, dx: number, dy: number) {
  const b = await box(page, w);
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

test('Plan tiles: dividers resize them, the sizes are remembered, double-click resets', async ({ page }) => {
  await openDemo(page);
  for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await expect(page.locator('#layout-plan')).not.toHaveClass(/drawing-curve/);
  await expect(page.locator('[data-divider="v3d"]')).toBeVisible();

  // the default: the tangential view clearly wider than each cross-section; the 3D view a quarter of
  // the bottom row, wider than a cross-section too
  const layoutW = await page.evaluate(() => document.getElementById('layout-plan')!.clientWidth);
  const cross = await page.evaluate(() => window.app.crossViews.map((v: { el: HTMLElement }) => v.el.offsetWidth));
  const tang0 = await width(page, 'tang');
  for (const c of cross) expect(tang0).toBeGreaterThan(c * 1.25);
  const v3d0 = await width(page, 'view3d');
  expect(v3d0 / layoutW).toBeGreaterThan(0.22);
  expect(v3d0).toBeGreaterThan(cross[0]);

  // drag: the 3D view wider, the axial view wider, the top row taller
  const ax0 = await width(page, 'planAxial');
  const top0 = await height(page, 'pano');
  await drag(page, 'v3d', -120, 0);
  await drag(page, 'axial', 80, 0);
  await drag(page, 'top', 0, 60);
  const v3d1 = await width(page, 'view3d');
  expect(v3d1 - v3d0).toBeGreaterThan(100);
  expect((await width(page, 'planAxial')) - ax0).toBeGreaterThan(60);
  expect((await height(page, 'pano')) - top0).toBeGreaterThan(40);
  // every view still has room
  for (const v of ['tang', 'pano']) expect(await width(page, v)).toBeGreaterThan(60);

  // remembered
  await page.reload();
  await page.click('[data-act="demo"]');
  await page.waitForFunction(() => !!window.app.vol);
  for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await expect(page.locator('#layout-plan')).not.toHaveClass(/drawing-curve/);
  expect(Math.abs((await width(page, 'view3d')) - v3d1)).toBeLessThan(3);

  // a double-click puts it back
  await page.locator('[data-divider="v3d"]').dblclick();
  expect(Math.abs((await width(page, 'view3d')) - v3d0)).toBeLessThan(3);

  // none while a view is maximised
  await page.evaluate(() => window.app.toggleMaximize(window.app.pano, false));
  await expect(page.locator('[data-divider="v3d"]')).toBeHidden();
});

test('a layout saved with the earlier, narrower tangential default gets the wider one', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('qdp.planLayout', JSON.stringify({ top: 0.46, axial: 0.28, tang: 0.16, v3d: 0.35 })));
  await openDemo(page);
  for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await expect(page.locator('#layout-plan')).not.toHaveClass(/drawing-curve/);
  const r = await page.evaluate(() => ({ tang: window.app.tang.el.offsetWidth as number, cross: window.app.crossViews[0].el.offsetWidth as number }));
  expect(r.tang).toBeGreaterThan(r.cross);
});
