// Guide sleeves of the implant library (surgical guide, stage 2): an implant's guide tube is custom
// or built around a sleeve that fits its model – the tube shows the sleeve's nominal seat, the sleeve
// is its own part, its platform distances are a choice; a size it does not fit makes the tube custom
// again. Sleeves are made in the library creator too.
import { type Page } from '@playwright/test';
import { clickView, expect, implantStlFolder, importTestLibrary, openDemo, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function libraryImplantWithTube(page: Page, size: string) {
  await openDemo(page);
  await importTestLibrary(page);
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.selectOption('#imp-brand', 'Testco');
  await page.selectOption('#imp-system', 'Taper TX');
  await page.selectOption('#imp-size', size);
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
}

const tube = (page: Page) => page.evaluate(() => window.app.implants[0].tube);

test('a tube around a library sleeve: seat, separate sleeve, platform distances, size change, undo, Objects, STL, project', async ({ page }) => {
  test.setTimeout(240_000);
  await libraryImplantWithTube(page, '4.5 × 10 mm');
  // both sleeves fit Ø 4.5
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toEqual(['Custom tube', 'Pilot 2.3', 'Guided 5.0']);
  await page.selectOption('#tube-kind', { label: 'Guided 5.0' });
  // the seat is the sleeve's outside, the height the sleeve's, the distance one it allows
  expect(await tube(page)).toMatchObject({ inner: 5.8, height: 5, offset: 4, sleeve: { name: 'Guided 5.0', inner: 5, outer: 5.8, height: 5 } });
  expect((await tube(page))!.outer).toBeCloseTo(8.2, 5);
  await expect(page.locator('#tube-inner')).toBeDisabled();
  await expect(page.locator('label[for="tube-inner"]')).toHaveText('Seat Ø');
  await expect(page.locator('#tube-offset-sel option')).toHaveText(['4', '6']);
  await page.selectOption('#tube-offset-sel', '6');
  expect((await tube(page))!.offset).toBe(6);
  await expect(page.locator('#tube-sleeve-info')).toContainText('set when the guide is exported');
  // the sleeve is its own part, from its library shape (with its collar), inside the tube
  const shape = await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants[0];
    const m = a.sleeveMesh(imp)!;
    const P = imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2);
    let lo = Infinity, hi = -Infinity, rmax = 0;
    for (let i = 0; i < m.pos.length; i += 3) {
      const q = [m.pos[i] - P[0], m.pos[i + 1] - P[1], m.pos[i + 2] - P[2]];
      const h = -(q[0] * imp.axis[0] + q[1] * imp.axis[1] + q[2] * imp.axis[2]);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
      rmax = Math.max(rmax, Math.hypot(q[0] + h * imp.axis[0], q[1] + h * imp.axis[1], q[2] + h * imp.axis[2]));
    }
    return { lo, hi, rmax, parts: a.allParts().filter((c: { kind: string }) => c.kind === 'sleeve').length };
  });
  expect(shape.lo).toBeCloseTo(6, 2);
  expect(shape.hi).toBeCloseTo(11, 2);
  expect(shape.rmax).toBeCloseTo(3.4, 2); // the collar: Ø outer + 1
  expect(shape.parts).toBe(1);
  // the Objects list: tube and sleeve, each hidden on its own
  await expect(page.locator('#objects')).toContainText('Sleeve');
  const id = await page.evaluate(() => window.app.implants[0].id);
  await page.click(`#obj-groups [data-k="sleeve${id}"]`);
  expect(await page.evaluate(() => window.app.sleeveMesh(window.app.implants[0]))).toBeNull();
  expect(await page.evaluate(() => !!window.app.tubeMesh(window.app.implants[0]))).toBe(true);
  await page.click(`#obj-groups [data-k="sleeve${id}"]`);
  // STL export lists the sleeve
  await page.click('#btn-export-menu');
  await page.click('#btn-export-stl');
  await expect(page.locator('.modal-backdrop')).toContainText('Sleeve Guided 5.0 on');
  await page.keyboard.press('Escape');

  // a size the sleeve does not fit: the tube becomes custom, the drill's bore the sleeve's; undo
  await page.selectOption('#imp-size', '4 × 10 mm');
  expect(await tube(page)).toMatchObject({ inner: 5, height: 5, offset: 6, sleeve: null });
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toEqual(['Custom tube', 'Pilot 2.3']);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await tube(page))?.sleeve?.name).toBe('Guided 5.0');

  // saved and reopened
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('sleeve.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.implants.length === 1, null, { timeout: 60_000 });
  expect(await tube(page)).toMatchObject({ offset: 6, sleeve: { name: 'Guided 5.0' } });
  await expect.poll(() => page.evaluate(() => !!window.app.sleeveMesh(window.app.implants[0]))).toBe(true);
});

test('a generic implant offers only a custom tube', async ({ page }) => {
  await libraryImplantWithTube(page, '4.5 × 10 mm');
  await page.selectOption('#imp-brand', '');
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toEqual(['Custom tube']);
  await expect(page.locator('#tube-kind')).toBeDisabled();
});

test('the library creator makes sleeves: size, platform distances, fit, shape, saved', async ({ page }) => {
  test.setTimeout(180_000);
  await openDemo(page);
  if (!(await page.locator('#panel-plan').isVisible())) await page.click('[data-panel="implants"]');
  if (!(await page.locator('#lib-box').evaluate((d: HTMLDetailsElement) => d.open))) await page.locator('#lib-box > summary').click();
  await page.click('#btn-lib-create');
  await page.setInputFiles('#lc-folder-input', implantStlFolder());
  await expect(page.locator('.lc-row.lc-z')).toHaveCount(4, { timeout: 60_000 });
  await page.locator('.lc-row.lc-s').click();
  await page.click('.lib-creator [data-a="sleeve"]');
  await expect(page.locator('.lc-row.lc-l')).toHaveCount(1);
  const f = (k: string) => page.locator(`.lc-fields [data-f="${k}"]`);
  await f('name').fill('Guided 4.2');
  await f('sl-inner').fill('4.2');
  await f('sl-inner').press('Enter');
  await f('sl-outer').fill('5');
  await f('sl-outer').press('Enter');
  await f('sl-offsets').fill('3, 1, 5');
  await f('sl-offsets').press('Enter');
  await f('fits-some').check();
  await page.locator('.lc-fits label', { hasText: '4 × 10 mm' }).locator('input').uncheck();
  await expect(page.locator('.lc-legend')).toContainText('sleeve bottom, 1 mm above it');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('.lib-creator [data-a="save"]')]);
  await dl.saveAs(test.info().outputPath('sleeves.qdplib'));
  await page.click('.app-ask .ask-ok'); // use it now
  await expect(page.locator('#lib-status')).toContainText('Version 1 · imported');
  await page.click('.lib-creator .modal-close');
  // planned: a 4.5 × 10 mm implant offers it, a 4 × 10 mm one does not
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.selectOption('#imp-brand', 'Testco');
  await page.selectOption('#imp-system', 'Creator CX');
  await page.selectOption('#imp-size', '4.5 × 10 mm');
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toEqual(['Custom tube', 'Guided 4.2']);
  await page.selectOption('#tube-kind', { label: 'Guided 4.2' });
  await expect(page.locator('#tube-offset-sel option')).toHaveText(['1', '3', '5']);
  await page.selectOption('#imp-size', '4 × 10 mm');
  await expect.poll(() => page.locator('#tube-kind option').allTextContents()).toEqual(['Custom tube']);
});
