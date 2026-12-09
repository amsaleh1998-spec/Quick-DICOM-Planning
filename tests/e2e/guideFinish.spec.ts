// Surgical guide, stage 7: finishing a frame guide in 3D – material added, taken away and smoothed
// with a brush, a bar added between two clicked points. The guide stays one piece, never enters the
// passive model and keeps its bores clear (measured on the built mesh); undo; the project.
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildStatus, crownTops, guideVersion, measureGuide, plan, screenOf } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

const settled = async (page: Page) => {
  await page.waitForTimeout(400);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 90_000 });
};
const strokes = (page: Page) => page.evaluate(() => window.app.guidePlan.strokes.length);

/** A drag in 3D from a world point, `dx` pixels to the right. */
async function drag(page: Page, w: number[], dx: number) {
  const s = await screenOf(page, w);
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(s.x + (dx * i) / 6, s.y + i, { steps: 1 });
  await page.mouse.up();
}

test('finishing: add, remove, smooth, a bar by hand – one piece, out of the passive model, bores clear; undo; project', async ({ page }) => {
  test.setTimeout(400_000);
  await plan(page);
  await page.click('button[data-panel="guide"]');
  await page.click('#btn-guide-start-frame');
  await expect.poll(() => page.evaluate(() => !!window.app.guideView.passive), { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('top');
    a.changed();
  });
  await page.waitForTimeout(300);
  await page.click('#btn-guide-contacts');
  const tops = await crownTops(page);
  for (const t of tops.slice(0, 2)) {
    const s = await screenOf(page, t);
    await page.mouse.click(s.x, s.y);
  }
  await page.click('#btn-guide-contacts');
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });

  await page.locator('#guide-finish-box > summary').click();
  // add: a drag over a pad
  await page.click('#btn-guide-add');
  await expect(page.locator('#guide-finish-hint')).toContainText('add material');
  let v = await guideVersion(page);
  await drag(page, tops[0], 25);
  await expect.poll(() => strokes(page)).toBe(1);
  expect(await page.evaluate(() => window.app.guidePlan.strokes[0].mode)).toBe('add');
  await expect.poll(() => guideVersion(page), { timeout: 90_000 }).toBeGreaterThan(v);
  await settled(page);
  // remove: a small nick in the other pad
  await page.fill('#guide-brush', '0.75');
  await page.press('#guide-brush', 'Enter');
  await page.click('#btn-guide-remove');
  await drag(page, tops[1], 6);
  await expect.poll(() => strokes(page)).toBe(2);
  expect(await page.evaluate(() => window.app.guidePlan.strokes[1])).toMatchObject({ mode: 'remove', r: 0.75 });
  await settled(page);
  // smooth
  await page.click('#btn-guide-smooth');
  await drag(page, tops[0], -15);
  await expect.poll(() => strokes(page)).toBe(3);
  await settled(page);
  // a drag that starts off the guide turns the view and adds nothing
  const fwd0 = await page.evaluate(() => [...window.app.view3d.fwd]);
  const box = await page.evaluate(() => {
    const r = window.app.view3d.el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.mouse.move(box.x + 30, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + box.height - 40, { steps: 4 });
  await page.mouse.up();
  expect(await strokes(page)).toBe(3);
  expect(await page.evaluate(() => [...window.app.view3d.fwd])).not.toEqual(fwd0);
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('top');
    a.changed();
  });
  await page.waitForTimeout(300);
  // a bar by hand: from one pad to the gum by the implant
  await page.click('#btn-guide-bar');
  const gum = await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants.find((i: { pin?: unknown }) => !i.pin);
    const F = a.frame;
    return imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2 + F[2][k] * 1.5 - F[0][k] * 5);
  });
  const sa = await screenOf(page, tops[1]);
  await page.mouse.click(sa.x, sa.y);
  await expect(page.locator('#guide-finish-hint')).toContainText('Click where the bar ends');
  v = await guideVersion(page);
  const sb = await screenOf(page, gum);
  await page.mouse.click(sb.x, sb.y);
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.bars.length)).toBe(1);
  await expect(page.locator('#guide-bars li')).toHaveCount(1);
  await expect.poll(() => guideVersion(page), { timeout: 90_000 }).toBeGreaterThan(v);
  await settled(page);
  await page.click('#btn-guide-bar');
  await expect(buildStatus(page)).toContainText('one piece');

  // measured on the built mesh: one piece, nothing inside the passive model, nothing in a bore
  const m = (await measureGuide(page))!;
  expect(m.components).toBe(1);
  expect(m.entered).toBe(0);
  expect(m.inBore).toBe(0);
  console.log(`finished guide in the browser: ${m.vertices} vertices, ${m.entered} inside the passive model, ${m.inBore} inside a bore`);

  // undo the bar, redo it
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.bars.length)).toBe(0);
  await page.keyboard.press('Control+y');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.bars.length)).toBe(1);
  await settled(page);

  // saved and reopened: the edits come back, the guide is built again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('finish.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  expect(await strokes(page)).toBe(3);
  expect(await page.evaluate(() => window.app.guidePlan.bars.length)).toBe(1);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  const m2 = (await measureGuide(page))!;
  expect(m2.entered).toBe(0);
  expect(m2.inBore).toBe(0);
});
