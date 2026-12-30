// Finishing a frame guide on the demo's lower-jaw scan: an inspection window clicked over a tooth
// (opened in the guide over its top, the housing kept); material added, taken away and smoothed
// with a brush. The guide stays one piece, never enters the passive model and keeps its bores
// clear (measured on the built mesh); undo; the project.
import { type Page } from '@playwright/test';
import { expect, openGuide, test } from './fixtures';
import { JAW, buildStatus, click3d, goStep, guideVersion, measureGuide, plan, screenOf, settled } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

const strokes = (page: Page) => page.evaluate(() => window.app.guidePlan.strokes.length);

/** A drag in 3D from a world point, `dx` pixels to the right. */
async function drag(page: Page, w: number[], dx: number) {
  const s = await screenOf(page, w);
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(s.x + (dx * i) / 6, s.y + i, { steps: 1 });
  await page.mouse.up();
}

/** Vertices of the built guide over a tooth's top (within 1.2 mm across, up to 5 mm above). */
const overTop = (page: Page, t: number[]) =>
  page.evaluate((t) => {
    const g = window.app.guideDesigner.guide() as { pos: Float32Array } | null;
    if (!g) return -1;
    let n = 0;
    for (let i = 0; i < g.pos.length; i += 3) if (Math.hypot(g.pos[i] - t[0], g.pos[i + 1] - t[1]) < 1.2 && g.pos[i + 2] > t[2] - 1 && g.pos[i + 2] < t[2] + 5) n++;
    return n;
  }, t);

test('finishing: an inspection window over a tooth, add, remove, smooth – one piece, out of the passive model, bores clear; undo; project', async ({ page }) => {
  test.setTimeout(400_000);
  await plan(page);
  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  await settled(page);
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  const molar = JAW.tooth[126];
  // the middle of its occlusal surface (on the arch, at the height of its cusps)
  const centre = [79, 64.95, molar[2]];
  expect(await overTop(page, centre)).toBeGreaterThan(0);

  // step 5: an inspection window over the molar distal of the gap
  await goStep(page, 4);
  await page.click('#btn-guide-windows');
  await expect(page.locator('#guide-finish-hint')).toContainText('Click a tooth');
  let v = await guideVersion(page);
  await click3d(page, molar);
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.windows.length)).toBe(1);
  await expect(page.locator('#guide-window-info')).toContainText('1 inspection window');
  await expect.poll(() => guideVersion(page), { timeout: 120_000 }).toBeGreaterThan(v);
  await settled(page);
  expect(await page.evaluate(() => !!window.app.guideView.windows)).toBe(true);
  // open over the tooth's top, the guide still one piece (the housing's bars are never cut)
  expect(await overTop(page, centre)).toBe(0);
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece');
  await goStep(page, 4);
  await page.click('#btn-guide-windows');

  // add: a drag over the contact surface of the tooth mesial of the gap
  const pad = [JAW.tooth[106][0], JAW.tooth[106][1], JAW.tooth[106][2] + 2];
  await page.click('#btn-guide-add');
  await expect(page.locator('#guide-finish-hint')).toContainText('add material');
  v = await guideVersion(page);
  await drag(page, pad, 25);
  await expect.poll(() => strokes(page)).toBe(1);
  expect(await page.evaluate(() => window.app.guidePlan.strokes[0].mode)).toBe('add');
  await expect.poll(() => guideVersion(page), { timeout: 120_000 }).toBeGreaterThan(v);
  await settled(page);
  // remove: a small nick
  await page.fill('#guide-brush', '0.75');
  await page.press('#guide-brush', 'Enter');
  await page.click('#btn-guide-remove');
  await drag(page, pad, 6);
  await expect.poll(() => strokes(page)).toBe(2);
  expect(await page.evaluate(() => window.app.guidePlan.strokes[1])).toMatchObject({ mode: 'remove', r: 0.75 });
  await settled(page);
  // smooth
  await page.click('#btn-guide-smooth');
  await drag(page, pad, -15);
  await expect.poll(() => strokes(page)).toBe(3);
  await settled(page);
  // a drag that starts off the guide and the model turns the view and adds nothing
  const fwd0 = await page.evaluate(() => [...window.app.view3d.fwd]);
  const box = await page.evaluate(() => {
    const r = window.app.view3d.el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 40, { steps: 4 });
  await page.mouse.up();
  expect(await strokes(page)).toBe(3);
  expect(await page.evaluate(() => [...window.app.view3d.fwd])).not.toEqual(fwd0);
  await page.click('#btn-guide-smooth');
  await expect(page.locator('#guide-finish-info')).toContainText('3 freeform edits');

  // measured on the built mesh: one piece, nothing inside the passive model, nothing in a bore
  await goStep(page, 3);
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece');
  const m = (await measureGuide(page))!;
  expect(m.components).toBe(1);
  expect(m.entered).toBe(0);
  expect(m.inBore).toBe(0);
  console.log(`finished guide in the browser: ${m.vertices} vertices, ${m.entered} inside the passive model, ${m.inBore} inside a bore`);

  // undo the last edit, redo it
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => strokes(page)).toBe(2);
  await page.keyboard.press('Control+y');
  await expect.poll(() => strokes(page)).toBe(3);
  await settled(page);

  // saved and reopened: the edits and the window come back, the guide is built again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('finish.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  expect(await strokes(page)).toBe(3);
  expect(await page.evaluate(() => window.app.guidePlan.windows.length)).toBe(1);
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  const m2 = (await measureGuide(page))!;
  expect(m2.entered).toBe(0);
  expect(m2.inBore).toBe(0);
  expect(await overTop(page, centre)).toBe(0);
});
