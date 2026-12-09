// Anchor pins (surgical guide, stage 3): placed like implants, custom (size, depth, a custom tube
// measured from where the pin enters the bone) or from the implant library with their sleeve; drawn
// in their own colour, listed apart, flagged near a nerve or an implant, saved and undone.
import { type Page } from '@playwright/test';
import { clickView, expect, importTestLibrary, openDemo, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function curve(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
}

const pinOf = (page: Page) => page.evaluate(() => window.app.implants.find((i: { pin?: unknown }) => i.pin));

test('anchor pins: custom and from the library, their tube, warnings, Objects, STL, undo, project', async ({ page }) => {
  test.setTimeout(240_000);
  await curve(page);
  await importTestLibrary(page);
  // an implant, then a pin beside it
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await page.click('#btn-add-pin');
  await expect(page.locator('#btn-add-pin')).toHaveText('Click where it enters the bone… (Esc)');
  await clickView(page, 'pano', 0.55, 0.5);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(2);
  let p = (await pinOf(page))!;
  expect(p.pin).toEqual({ depth: 8, lib: null });
  expect([p.diameter, p.length, p.name]).toEqual([1.5, 15, 'Pin 1']);
  // its own section; the implant's model, abutment and tooth chart are not offered
  await expect(page.locator('#pin-box')).toBeVisible();
  await expect(page.locator('#imp-brand')).toBeHidden();
  await expect(page.locator('#imp-teeth')).toBeHidden();
  await expect(page.locator('summary', { hasText: 'Abutment and prosthetic axis' })).toBeHidden();
  await expect(page.locator('#implant-list li.sel .pin-tag')).toHaveText('PIN');
  // depth: where it enters moves, the tip stays
  const tip0 = await page.evaluate(() => {
    const q = window.app.selectedImplant();
    return q.center.map((c: number, k: number) => c + (q.axis[k] * q.length) / 2);
  });
  await page.fill('#pin-depth', '6');
  await page.press('#pin-depth', 'Enter');
  p = (await pinOf(page))!;
  expect(p.pin.depth).toBe(6);
  const tip1 = p.center.map((c: number, k: number) => c + (p.axis[k] * p.length) / 2);
  expect(Math.hypot(...tip1.map((v: number, k: number) => v - tip0[k]))).toBeLessThan(1e-6);

  // a custom tube for it: a bore for the pin, measured from where it enters the bone
  await page.locator('#tube-box > summary').click();
  await expect(page.locator('#tube-on-label')).toHaveText('Guide tube on this pin');
  await page.check('#tube-on');
  expect((await pinOf(page))!.tube).toEqual({ inner: 1.6, outer: 4.5, height: 5, offset: 3, sleeve: null });
  await expect(page.locator('#tube-offset-label')).toHaveText('Entry → bottom');
  const bottom = await page.evaluate(() => {
    const a = window.app;
    const q = a.selectedImplant();
    const tip = q.center.map((c: number, k: number) => c + (q.axis[k] * q.length) / 2);
    const entry = tip.map((v: number, k: number) => v - q.axis[k] * q.pin.depth);
    const m = a.tubeMesh(q)!;
    let lo = Infinity;
    for (let i = 0; i < m.pos.length; i += 3) lo = Math.min(lo, -((m.pos[i] - entry[0]) * q.axis[0] + (m.pos[i + 1] - entry[1]) * q.axis[1] + (m.pos[i + 2] - entry[2]) * q.axis[2]));
    return lo;
  });
  expect(bottom).toBeCloseTo(3, 4);

  // from the library: its size, its tube built around its sleeve
  await expect.poll(() => page.locator('#pin-kind option').allTextContents()).toEqual(['Custom pin', 'Fixation 1.5 (Ø1.5 × 15)', 'Fixation 2.0 (Ø2 × 20)']);
  await page.selectOption('#pin-kind', { label: 'Fixation 2.0 (Ø2 × 20)' });
  p = (await pinOf(page))!;
  expect([p.diameter, p.length, p.pin.lib.name, p.pin.depth]).toEqual([2, 20, 'Fixation 2.0', 6]);
  expect(p.tube).toMatchObject({ inner: 3.6, height: 6, offset: 3, sleeve: { name: 'Pin sleeve 2.0', inner: 2.05, outer: 3.6 } });
  await expect(page.locator('#pin-d')).toBeDisabled();
  await expect(page.locator('#tube-offset-sel option')).toHaveText(['3', '5']);
  await expect.poll(() => page.evaluate(() => !!window.app.sleeveMesh(window.app.selectedImplant()))).toBe(true);
  // undo (with the focus out of the dropdown, which keeps Ctrl+Z for itself): custom again
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await pinOf(page))!.pin.lib).toBeNull();

  // listed apart under Objects, exported as an anchor pin
  await expect(page.locator('#objects')).toContainText('Anchor pins');
  await page.click('#btn-export-menu');
  await page.click('#btn-export-stl');
  await expect(page.locator('.modal-backdrop')).toContainText('Anchor pin Pin 1');
  await page.keyboard.press('Escape');
  // not in the angle table
  expect(await page.evaluate(() => window.app.angleTable().length)).toBe(0);

  // next to the implant (0.5 mm from its wall): flagged
  await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants.find((i: { pin?: unknown }) => !i.pin);
    const q = a.selectedImplant();
    const F = a.frame;
    const off = imp.diameter / 2 + q.diameter / 2 + 0.5;
    const tip = imp.center.map((c: number, k: number) => c + F[0][k] * off);
    q.axis = [...imp.axis];
    q.center = tip.map((v: number, k: number) => v);
    a.changed();
  });
  await expect(page.locator('#pin-warn')).toContainText('from implant');
  await expect(page.locator('#implant-list li.sel .warn')).toHaveCount(1);

  // saved and reopened
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('pins.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.implants.length === 2, null, { timeout: 60_000 });
  p = (await pinOf(page))!;
  expect(p.pin).toEqual({ depth: 6, lib: null });
  expect(p.tube.inner).toBe(1.6);
});

test('a pin near a nerve is flagged', async ({ page }) => {
  await curve(page);
  await page.click('#btn-add-pin');
  await clickView(page, 'pano', 0.5, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  // a nerve running 1 mm beside the pin's tip
  await page.evaluate(() => {
    const a = window.app;
    const q = a.implants[0];
    const tip = q.center.map((c: number, k: number) => c + (q.axis[k] * q.length) / 2);
    const F = a.frame;
    const r = q.diameter / 2 + 1 + 1.25; // pin wall to nerve wall: 1 mm (nerve Ø 2.5)
    const at = (t: number) => tip.map((v: number, k: number) => v + F[0][k] * t + F[1][k] * r);
    a.nerves.push({ id: 77, name: 'Right IAN', side: 'right', pts: [at(-10), at(10)], diameter: 2.5, visible: true });
    a.changed();
  });
  await expect(page.locator('#pin-warn')).toContainText('the nerve Right IAN');
});
