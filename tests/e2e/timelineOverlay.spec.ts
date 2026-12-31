// The timeline's transparency mode (one CBCT over another) and rulers from one CBCT to another.
import type { Page } from '@playwright/test';
import { DEMO_CYST } from '../../src/demoFollowUp';
import { expect, openDemo, test } from './fixtures';

/** The demo with its two later scans (a growing cyst); T0 shown, the crosshair in the cyst. */
async function openTimeline(page: Page) {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await openDemo(page);
  await page.click('#rail [data-panel="timeline"]');
  await page.click('#btn-tl-demo');
  for (let i = 0; i < 2; i++) {
    await page.click('.fu-jaws [data-how="lower"]', { timeout: 30_000 });
    await expect(page.locator('#fu-result')).toContainText('Mandible on mandible', { timeout: 60_000 });
    await page.click('#fu-keep');
  }
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await expect(page.locator('.tl-chip.on')).toContainText('T0');
  await page.keyboard.press('1');
  await page.evaluate((p) => {
    window.app.X = [...p];
    window.app.changed();
  }, DEMO_CYST);
  // (the views laid out and drawn: places on the screen are read from them)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  await page.waitForFunction(() => window.app.views.every((v: { ready: boolean }) => v.ready), null, { timeout: 30_000 });
}

/** The axial image: its mean grey in the ring the cyst grew into, once every view is drawn. */
async function ring(page: Page) {
  await page.waitForFunction(() => window.app.views.every((v: { ready: boolean }) => v.ready));
  return page.evaluate(([x, y, z]) => {
    const v = window.app.mprViews[0];
    v.render();
    const c = v.imgCanvas as HTMLCanvasElement;
    const g = c.getContext('2d')!;
    let s = 0;
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      const q = v.screenPoint([x + 2.7 * Math.cos(a), y + 2.7 * Math.sin(a), z]);
      s += g.getImageData(Math.round(q[0] * v.imgScale), Math.round(q[1] * v.imgScale), 1, 1).data[0] / 12;
    }
    return s;
  }, DEMO_CYST);
}
const setSlider = (page: Page, pct: number) =>
  page.locator('.timeline-over input').evaluate((e, v) => {
    (e as HTMLInputElement).value = String(v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
  }, pct);
/** The client position of a place `d` mm from the cyst's centre in the axial view. */
async function at(page: Page, d: [number, number]) {
  const [x, y] = await page.evaluate(([c, e]) => window.app.mprViews[0].screenPoint([c[0] + e[0], c[1] + e[1], c[2]]), [[...DEMO_CYST], d] as const);
  const box = (await page.evaluate(() => {
    const r = window.app.mprViews[0].el.getBoundingClientRect();
    return [r.x, r.y];
  }))!;
  return [box[0] + x, box[1] + y] as const;
}
interface Ruler {
  span: string;
  shown: boolean;
  mm: number;
  a: number[];
  b: number[];
}
const rulers = (page: Page): Promise<Ruler[]> =>
  page.evaluate(() => {
    const a = window.app;
    return a.measurements.map((m: { a: number[]; b: number[] }) => ({ span: a.measurementSpan(m), shown: a.measurementShown(m), mm: Math.hypot(...m.a.map((v, i) => v - m.b[i])), a: m.a, b: m.b }));
  });

test('one CBCT over another, as transparent as wanted, in every view', async ({ page }) => {
  test.setTimeout(170_000);
  await openTimeline(page);
  const t0 = await ring(page);
  await page.keyboard.press(']');
  const t1 = await ring(page);
  expect(t0 - t1).toBeGreaterThan(25); // (bone at T0, cyst at T1)

  // on while T1 is shown: T1 over T0, half and half
  await page.click('.tl-overlay');
  await expect(page.locator('.timeline-over')).toBeVisible();
  await expect(page.locator('.tl-mix')).toContainText('T1 transparency');
  await expect(page.locator('.timeline-over output')).toHaveText('50 %');
  await expect(page.locator('.tl-under option:checked')).toHaveText('T0');
  expect(Math.abs((await ring(page)) - (t0 + t1) / 2)).toBeLessThan(3);
  await setSlider(page, 25);
  await expect(page.locator('.timeline-over output')).toHaveText('25 %');
  expect(Math.abs((await ring(page)) - (0.25 * t0 + 0.75 * t1))).toBeLessThan(3);
  await setSlider(page, 100);
  expect(Math.abs((await ring(page)) - t0)).toBeLessThan(2);
  await setSlider(page, 0);
  expect(Math.abs((await ring(page)) - t1)).toBeLessThan(2);
  // the views say so, and the value under the pointer is both CBCTs'
  await setSlider(page, 50);
  await expect.poll(() => page.evaluate(() => window.app.mprViews[0].shownHeader.title)).toContain('T1 over T0');
  await page.mouse.move(...(await at(page, [0, 2.7])));
  await expect(page.locator('body')).toContainText(/value T0 \d+ \/ T1 -?\d+/);

  // 3D: T1's picture mixed with T0's
  const v3d = async () => {
    await page.waitForFunction(() => window.app.views.every((v: { ready: boolean }) => v.ready), null, { timeout: 60_000 });
    return page.evaluate(() => {
      const c = window.app.view3d.capture() as HTMLCanvasElement;
      const d = c.getContext('2d')!.getImageData(0, 40, c.width, c.height - 80).data;
      return Array.from({ length: Math.floor(d.length / 4) }, (_, i) => d[i * 4]);
    });
  };
  const both = await v3d();
  await setSlider(page, 0);
  const top = await v3d();
  await setSlider(page, 100);
  const below = await v3d();
  let off = 0, apart = 0;
  both.forEach((x, i) => {
    off += Math.abs(x - (top[i] + below[i]) / 2) / both.length;
    apart += Math.abs(top[i] - below[i]) / both.length;
  });
  expect(apart).toBeGreaterThan(0.2);
  expect(off).toBeLessThan(apart / 4);

  // ] : T2 over T0; [ back to T0: that one alone; another one underneath; picking the shown one swaps
  await setSlider(page, 50);
  await page.keyboard.press(']');
  await expect(page.locator('.tl-mix')).toContainText('T2 transparency');
  await page.selectOption('.tl-under select', { label: 'T1' });
  await expect.poll(() => page.evaluate(() => window.app.mprViews[0].shownHeader.title)).toContain('T2 over T1');
  await page.selectOption('.tl-under select', { label: 'T2' });
  await expect(page.locator('.tl-chip.on')).toContainText('T1');
  await page.selectOption('.tl-under select', { label: 'T0' });
  await page.keyboard.press('[');
  await expect(page.locator('.tl-alone')).toContainText('T0 alone');
  expect(Math.abs((await ring(page)) - t0)).toBeLessThan(2);
  // the panel's button does the same; on again while T0 is shown: the next one comes over it
  await page.click('#rail [data-panel="timeline"]');
  await page.click('#btn-tl-overlay');
  await expect(page.locator('.timeline-over')).toBeHidden();
  await page.click('#btn-tl-overlay');
  await expect(page.locator('.tl-mix')).toContainText('T1 transparency');

  // the panoramic view too (its image comes from a worker), and a tool of the open CBCT ends the mode
  await page.evaluate(() => {
    const a = window.app;
    a.setCurve([-28, -14, 0, 14, 28].map((t) => [t, 20 + 0.064 * t * t - a.O[1]]));
    a.drawing = null;
    a.changed();
  });
  await page.keyboard.press('2');
  await page.waitForFunction(() => window.app.views.every((v: { ready: boolean }) => v.ready), null, { timeout: 60_000 });
  // (0: a view just opened, not drawn yet)
  const layers = () => page.evaluate(() => [window.app.pano, window.app.planAxial, window.app.tang].map((v) => (v.values?.length ?? 0) / (v.imgW * v.imgH)));
  await expect.poll(layers).toEqual([2, 2, 2]);
  await page.evaluate(() => window.app.setSegTool('grow'));
  await expect(page.locator('.timeline-over')).toBeHidden();
  await expect(page.locator('.tl-chip.on')).toContainText('T0');
  await expect.poll(layers).toEqual([1, 1, 1]);
});

test('a ruler starts on one CBCT and ends on another', async ({ page }) => {
  test.setTimeout(170_000);
  await openTimeline(page);
  // the first point on T0, ] , the second on T1 – measured with the mouse
  await page.keyboard.press('r');
  await page.mouse.click(...(await at(page, [2, 0])));
  await page.keyboard.press(']');
  await expect(page.locator('.tl-chip.on')).toContainText('T1');
  await expect(page.locator('#status-msg')).toContainText("ruler's second point");
  expect((await rulers(page)).map((r) => r.shown)).toEqual([true]); // (still there, waiting)
  await page.mouse.move(...(await at(page, [5, 0])));
  await page.mouse.click(...(await at(page, [7, 0])));
  const [r] = await rulers(page);
  expect(r.span).toBe('T0 – T1');
  // (each end where it was clicked, to the pixel)
  r.a.forEach((v, i) => expect(Math.abs(v - DEMO_CYST[i] - [2, 0, 0][i])).toBeLessThan(0.4));
  r.b.forEach((v, i) => expect(Math.abs(v - DEMO_CYST[i] - [7, 0, 0][i])).toBeLessThan(0.4));
  expect(await page.evaluate(() => window.app.ruler)).toBe(false);
  await expect(page.locator('#tl-list li').nth(0)).toContainText(/T0 – T1: (4\.[6-9]|5\.[0-4]) mm/);
  // on both of its CBCTs, not on the third
  const shown: boolean[] = [];
  await page.keyboard.press('[');
  for (let i = 0; i < 3; i++) {
    shown.push((await rulers(page))[0].shown);
    await page.keyboard.press(']');
  }
  expect(shown).toEqual([true, true, false]);

  // the same with a click on the bar between the points, backwards, and by dragging with ] on the way
  await page.keyboard.press('r');
  await page.mouse.click(...(await at(page, [0, -6])));
  await page.click('.tl-chip:has-text("T1")');
  await page.mouse.click(...(await at(page, [0, 4])));
  await page.click('.tl-chip:has-text("T0")');
  await page.keyboard.press('r');
  await page.mouse.move(...(await at(page, [-8, -8])));
  await page.mouse.down();
  await page.mouse.move(...(await at(page, [-4, -8])), { steps: 3 });
  await page.keyboard.press(']');
  await page.mouse.move(...(await at(page, [0, -8])), { steps: 3 });
  await page.mouse.up();
  expect((await rulers(page)).map((x) => x.span)).toEqual(['T0 – T1', 'T1 – T2', 'T0 – T1']);
  // on one CBCT as before; Esc while it waits drops it
  await page.keyboard.press('r');
  await page.mouse.click(...(await at(page, [-6, 6])));
  await page.keyboard.press(']');
  await page.keyboard.press('[');
  await page.mouse.click(...(await at(page, [-1, 6])));
  await page.keyboard.press('r');
  await page.mouse.click(...(await at(page, [-6, 9])));
  await page.keyboard.press(']');
  await page.keyboard.press('Escape');
  expect((await rulers(page)).map((x) => x.span)).toEqual(['T0 – T1', 'T1 – T2', 'T0 – T1', '']);
  // with the two over each other, a ruler goes from the one below to the one on top
  await page.click('.tl-chip:has-text("T1")');
  await page.click('.tl-overlay');
  await page.keyboard.press('r');
  await page.mouse.click(...(await at(page, [3, 9])));
  await page.mouse.click(...(await at(page, [8, 9])));
  expect((await rulers(page))[4].span).toBe('T0 – T1');
  await page.click('.tl-overlay');

  // undo and redo; saved and opened again
  await page.keyboard.press('Control+z');
  expect(await rulers(page)).toHaveLength(4);
  await page.keyboard.press('Control+y');
  expect((await rulers(page))[4].span).toBe('T0 – T1');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('rulers.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.times.followUps.length === 2, null, { timeout: 60_000 });
  expect((await rulers(page)).map((x) => x.span)).toEqual(['T0 – T1', 'T1 – T2', 'T0 – T1', '', 'T0 – T1']);
  // without T1 its rulers go too
  await page.keyboard.press(']');
  if (!(await page.locator('#btn-tl-remove').isVisible())) await page.click('#rail [data-panel="timeline"]');
  await page.click('#btn-tl-remove');
  expect(await rulers(page)).toHaveLength(0);
  await page.keyboard.press('Control+z');
  expect(await rulers(page)).toHaveLength(5);
});
