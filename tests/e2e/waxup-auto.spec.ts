// Waxup: teeth put into their ideal position from the jaw scan, and moved with the handles on the
// tooth, snapping, the arrow keys and the panel's step buttons.
import { type Page } from '@playwright/test';
import { expect, openDemo, test } from './fixtures';

test.use({ viewport: { width: 1200, height: 760 } });

const T = (page: Page, fdi = 36) => page.evaluate((fdi) => window.app.wax.model.tooth(fdi).T.slice() as number[], fdi);
const center = (page: Page, fdi = 36) => page.evaluate((fdi) => window.app.wax.model.center(window.app.wax.model.tooth(fdi)) as number[], fdi);
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** how far a tooth went along its own directions (along the arch, buccal, occlusal) */
const went = async (page: Page, c0: number[], fdi = 36) => {
  const c = await center(page, fdi);
  const ax = await page.evaluate((fdi) => window.app.wax.axes(window.app.wax.model.tooth(fdi)), fdi);
  const d = c.map((v, i) => v - c0[i]);
  return [ax.md, ax.bl, ax.oc].map((a: number[]) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2]);
};
const onScreen = (page: Page, fdi = 36) =>
  page.evaluate((fdi) => {
    const a = window.app;
    const s = a.view3d.projectPoint(a.wax.model.center(a.wax.model.tooth(fdi)));
    const r = a.view3d.el.getBoundingClientRect();
    return [r.x + s[0], r.y + s[1]] as [number, number];
  }, fdi);

/** demo CBCT with the demo jaw scan (tooth 36 missing), Waxup panel open, seen from above */
async function jawScan(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  await page.click('[data-panel="scans"]');
  await page.click('#btn-demo-scan');
  await expect.poll(() => page.evaluate(() => window.app.scans.length), { timeout: 60_000 }).toBe(1);
  await page.click('[data-panel="waxup"]');
  await expect(page.locator('#wax-missing')).toBeEnabled({ timeout: 20_000 });
}
async function fromAbove(page: Page) {
  await page.evaluate(() => {
    window.app.showUnsegmented = false;
    window.app.view3d.setPreset('top');
    window.app.changed();
  });
  await page.waitForTimeout(600);
}
/** the pointer on a handle: around the tooth, where the status line says what it does */
async function onHandle(page: Page, what: RegExp): Promise<[number, number]> {
  const [x, y] = await onScreen(page);
  for (let r = 20; r < 80; r += 6)
    for (let a = 0; a < 360; a += 12) {
      const q: [number, number] = [x + r * Math.cos((a * Math.PI) / 180), y + r * Math.sin((a * Math.PI) / 180)];
      await page.mouse.move(q[0], q[1]);
      const hit = await page.evaluate(() => (window.app.wax.hoverCtl?.startsWith('grip:') ? document.getElementById('status-msg')!.textContent! : ''));
      if (what.test(hit)) return q;
    }
  throw new Error(`no handle ${what}`);
}

test('the missing tooth is found in the jaw scan and set into its ideal position', async ({ page }) => {
  test.setTimeout(180_000);
  await jawScan(page);
  // (no panoramic curve is needed)
  expect(await page.evaluate(() => window.app.curves.length)).toBe(0);
  await page.click('#wax-missing');
  await expect.poll(() => page.evaluate(() => window.app.wax.model.teeth.map((t: { fdi: number }) => t.fdi)), { timeout: 30_000 }).toEqual([36]);
  await expect(page.locator('#status-msg')).toContainText('Tooth 36 set between its neighbours');
  const ideal = await T(page), c0 = await center(page);

  // moved, turned and sized away with the step buttons, it comes back
  await page.click('[data-stepmm="0.5"]');
  for (let i = 0; i < 4; i++) await page.click('[data-step="bl"][data-v="1"]');
  for (const [i, v] of (await went(page, c0)).entries()) expect(v).toBeCloseTo([0, 2, 0][i], 1);
  await page.click('[data-step="turn"][data-v="1"]');
  await page.click('[data-step="size"][data-v="1"]');
  await expect(page.locator('#wax-auto')).toHaveText('Auto position tooth 36');
  await page.click('#wax-auto');
  await expect(page.locator('#status-msg')).toContainText('Ctrl+Z undoes it');
  expect(dist(await center(page), c0)).toBeLessThan(0.05);
  (await T(page)).forEach((v, i) => expect(v).toBeCloseTo(ideal[i], 1));
  // … and undo brings the changed place back
  await page.keyboard.press('Control+z');
  expect(dist(await center(page), c0)).toBeGreaterThan(1.5);

  // a tooth of the chart lands in its place as well; without the scans it needs the curve
  await page.keyboard.press('Delete');
  await page.click('#wax-chart [data-tooth="36"]');
  await expect.poll(() => page.evaluate(() => window.app.wax.model.teeth.length)).toBe(1);
  expect(dist(await center(page), c0)).toBeLessThan(0.05);
  await page.keyboard.press('Delete');
  await page.uncheck('#wax-by-scans');
  await expect(page.locator('#wax-chart')).toHaveClass(/disabled/);
});

for (const tab of ['simple', 'chain'] as const)
  test(`handles, snapping and arrow keys move a tooth (${tab})`, async ({ page }) => {
    test.setTimeout(180_000);
    await jawScan(page);
    await page.click('#wax-missing');
    await expect.poll(() => page.evaluate(() => window.app.wax.model.teeth.length), { timeout: 30_000 }).toBe(1);
    if (tab === 'chain') await page.click('[data-wtab="chain"]');
    await fromAbove(page);
    const c0 = await center(page);

    // the arrow moves it along the arch only, however the mouse goes
    let q = await onHandle(page, /move tooth 36 along the arch/);
    await page.mouse.down();
    await page.mouse.move(q[0] + 12, q[1] - 34, { steps: 6 });
    await page.mouse.up();
    let w = await went(page, c0);
    expect(Math.abs(w[0])).toBeGreaterThan(1);
    expect(Math.hypot(w[1], w[2])).toBeLessThan(0.05);

    // a drag of the tooth keeps its height, and near its ideal position it snaps to it
    q = await onScreen(page);
    await page.mouse.move(q[0], q[1]);
    await page.mouse.move(q[0] + 0.5, q[1]);
    await page.mouse.down();
    await page.mouse.move(q[0] + 40, q[1] + 25, { steps: 5 });
    w = await went(page, c0);
    expect(Math.hypot(w[0], w[1])).toBeGreaterThan(1.5);
    expect(Math.abs(w[2])).toBeLessThan(0.1);
    // back to within a few pixels of where the ideal position is on screen
    const home = await page.evaluate((c) => {
      const a = window.app, s = a.view3d.projectPoint(c), r = a.view3d.el.getBoundingClientRect();
      return [r.x + s[0], r.y + s[1]];
    }, c0);
    await page.mouse.move(home[0] + 2, home[1] + 1, { steps: 5 });
    expect(dist(await center(page), c0)).toBeLessThan(0.02);
    // Alt: exactly where the mouse is
    await page.keyboard.down('Alt');
    await page.mouse.move(home[0] + 3, home[1] + 2);
    expect(dist(await center(page), c0)).toBeGreaterThan(0.1);
    await page.keyboard.up('Alt');
    await page.mouse.up();

    // arrow keys: steps of 0.1 mm across the screen; Ctrl turns
    const c1 = await center(page), T1 = await T(page);
    const s1 = await onScreen(page);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    expect(dist(await center(page), c1)).toBeCloseTo(0.5, 2);
    expect((await onScreen(page))[0]).toBeGreaterThan(s1[0]);
    // (steps within a second are undone together; a slow machine may take longer between them)
    for (let i = 0; i < 5 && dist(await center(page), c1) > 1e-6; i++) await page.keyboard.press('Control+z');
    expect(dist(await center(page), c1)).toBeLessThan(1e-6);
    await page.keyboard.press('Control+ArrowRight');
    expect(dist(await center(page), c1)).toBeLessThan(0.01);
    expect(await T(page)).not.toEqual(T1);

    // the size knob
    q = await onHandle(page, /larger or smaller/);
    const [x, y] = await onScreen(page);
    await page.mouse.down();
    await page.mouse.move(q[0] + (q[0] - x) * 0.3, q[1] + (q[1] - y) * 0.3, { steps: 5 });
    await page.mouse.up();
    const k = Math.cbrt(Math.abs(det(await T(page))) / Math.abs(det(T1)));
    expect(k).toBeGreaterThan(1.2);
    expect(k).toBeLessThan(1.4);
  });

const det = (m: number[]) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
