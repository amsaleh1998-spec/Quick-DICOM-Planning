// Library abutments in planning: an implant of a library model offers none, the generic MUAs and
// the library abutments that fit it; a library abutment is drawn from its mesh, carries its own
// prosthetic axis, turns around the implant, hides, follows size changes, undoes, is exported, and
// comes back with the project (as a generic MUA of its shape when the library is not there).
import { type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { clickView, expect, importTestLibrary, openDemo, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function libraryImplant(page: Page, size: string) {
  await openDemo(page);
  await importTestLibrary(page);
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await expect(page.locator('#imp-brand option')).not.toHaveCount(1, { timeout: 15_000 });
  await page.selectOption('#imp-brand', 'Testco');
  await page.selectOption('#imp-system', 'Taper TX');
  await page.selectOption('#imp-size', size);
  await page.locator('summary', { hasText: 'Abutment and prosthetic axis' }).click();
}

const options = (page: Page) => page.locator('#ab-type option').allTextContents();
/** angle (°) between the prosthetic axis and the implant's coronal axis */
const tilt = (page: Page) =>
  page.evaluate(() => {
    const a = window.app;
    const imp = a.selectedImplant() ?? a.implants[0];
    const d = a.prostheticAxis(imp);
    return (Math.acos(-(d[0] * imp.axis[0] + d[1] * imp.axis[1] + d[2] * imp.axis[2])) * 180) / Math.PI;
  });

test('library abutments: offered when they fit, drawn from their mesh, own axis, rotation, hide, size change, undo, export, project', async ({ page }) => {
  test.setTimeout(240_000);
  await libraryImplant(page, '4.5 × 10 mm');
  // both abutments fit Ø 4.5 (the 17° one only Ø 4.5 and 5)
  await expect.poll(() => options(page)).toEqual(['None', 'Straight MUA 0°', 'Angled MUA 17°', 'Angled MUA 30°', 'Straight GH2', 'Angled 17° GH3']);
  await page.selectOption('#ab-type', { label: 'Angled 17° GH3' });
  const ab = () => page.evaluate(() => window.app.selectedImplant().abutment);
  expect(await ab()).toMatchObject({ angle: 17, gingivalHeight: 3, lib: { id: 'Testco / Taper TX / abutment: Angled 17° GH3', name: 'Angled 17° GH3' } });
  await expect(page.locator('#ab-lib-info')).toContainText('17° · GH 3 mm');
  await expect(page.locator('#ab-height-row')).toBeHidden();
  // drawn from its mesh (loaded with its system) everywhere: the 3D view's key says so
  await expect.poll(() => page.evaluate(() => !!window.app.abutmentMesh(window.app.selectedImplant()))).toBe(true);
  // its own prosthetic axis: 17° from the implant axis, starting at its top
  expect(await tilt(page)).toBeCloseTo(17, 0);
  const axisStart = await page.evaluate(() => {
    const a = window.app;
    const imp = a.selectedImplant();
    const p = a.libAbutmentPlacement(imp)!;
    const P = imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2);
    return -((p.axisStart[0] - P[0]) * imp.axis[0] + (p.axisStart[1] - P[1]) * imp.axis[1] + (p.axisStart[2] - P[2]) * imp.axis[2]);
  });
  expect(axisStart).toBeGreaterThan(4.5); // GH 3 + the head
  // turning it around the implant turns its axis
  const d0 = await page.evaluate(() => window.app.prostheticAxis(window.app.selectedImplant()));
  await page.$eval('#ab-rot', (e: HTMLInputElement) => ((e.value = '90'), e.dispatchEvent(new Event('input'))));
  const d1 = await page.evaluate(() => window.app.prostheticAxis(window.app.selectedImplant()));
  expect(Math.abs(d0[0] * d1[0] + d0[1] * d1[1] + d0[2] * d1[2])).toBeLessThan(0.99);
  expect(await tilt(page)).toBeCloseTo(17, 0);
  // auto-align: only the rotation – its angulation is its own
  await page.click('#btn-ab-auto');
  expect((await ab())!.angle).toBe(17);
  // the Objects list names it, and hides it
  await expect(page.locator('#objects')).toContainText('Abutments');
  await page.click('#obj-groups [data-k="abutments"]');
  expect(await page.evaluate(() => window.app.abutmentMesh(window.app.selectedImplant()))).toBeNull();
  await page.click('#obj-groups [data-k="abutments"]');
  // the STL export lists it by name
  await page.click('#btn-export-menu');
  await page.click('#btn-export-stl');
  await expect(page.locator('.modal-backdrop')).toContainText('Angled 17° GH3 on');
  await page.keyboard.press('Escape');

  // a size it does not fit: it becomes a generic MUA of its shape; undo brings it back
  await page.selectOption('#imp-size', '4 × 10 mm');
  expect(await ab()).toMatchObject({ angle: 17, gingivalHeight: 3, lib: null });
  await expect.poll(() => options(page)).toEqual(['None', 'Straight MUA 0°', 'Angled MUA 17°', 'Angled MUA 30°', 'Straight GH2']);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await ab())?.lib?.name).toBe('Angled 17° GH3');

  // saved and reopened with the project
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('abutment.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.implants.length === 1, null, { timeout: 60_000 });
  expect((await page.evaluate(() => window.app.implants[0].abutment))!.lib.name).toBe('Angled 17° GH3');
  await expect.poll(() => page.evaluate(() => !!window.app.abutmentMesh(window.app.implants[0]))).toBe(true);

  // without its library: kept by name, drawn as a generic MUA of the same angulation and height
  // (the project brought its panel back: the Implants panel may be open already)
  if (!(await page.locator('#panel-plan').isVisible())) await page.click('[data-panel="implants"]');
  if (!(await page.locator('#lib-box').evaluate((d: HTMLDetailsElement) => d.open))) await page.locator('#lib-box > summary').click();
  await page.click('#btn-lib-remove');
  await page.click('.app-ask .ask-ok');
  await expect(page.locator('#lib-status')).toContainText('No implant library');
  expect(await page.evaluate(() => window.app.abutmentMesh(window.app.implants[0]))).toBeNull();
  expect(await page.evaluate(() => window.app.implants[0].abutment.lib.name)).toBe('Angled 17° GH3');
  expect(await tilt(page)).toBeCloseTo(17, 0);
});

test('a generic implant offers only the generic MUAs', async ({ page }) => {
  await openDemo(page);
  await importTestLibrary(page);
  for (const [x, y] of [[0.22, 0.72], [0.38, 0.3], [0.62, 0.3], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.selectOption('#imp-brand', '');
  await expect.poll(() => options(page)).toEqual(['None', 'Straight MUA 0°', 'Angled MUA 17°', 'Angled MUA 30°']);
});

test('the prosthetic axis of a library abutment starts at its screw channel, and dragging its top tilts the implant', async ({ page }) => {
  test.setTimeout(180_000);
  await libraryImplant(page, '4.5 × 10 mm');
  await page.selectOption('#ab-type', { label: 'Angled 17° GH3' });
  await page.evaluate(() => window.app.selectImplant(null, false));
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants[0];
    const p = a.libAbutmentPlacement(imp)!;
    const ed = (a.pano as unknown as { editor: { prostheticTop(i: unknown): number[] } }).editor;
    const top = ed.prostheticTop(imp);
    // the handle: 15 mm along the library axis from where its screw channel opens
    const expected = p.axisStart.map((v: number, k: number) => v + p.axisDir[k] * 15);
    const s = a.pano.screenPoint(top as [number, number, number])!;
    const r = a.pano.el.getBoundingClientRect();
    return { off: Math.hypot(...top.map((v: number, k: number) => v - expected[k])), axis: [...imp.axis], x: r.x + s[0], y: r.y + s[1] };
  });
  expect(before.off).toBeLessThan(1e-6);
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(before.x + i * 6, before.y + i, { steps: 1 });
  await page.mouse.up();
  const axis = await page.evaluate(() => [...window.app.implants[0].axis]);
  const angle = (Math.acos(Math.min(1, before.axis.reduce((s: number, v: number, k: number) => s + v * axis[k], 0))) * 180) / Math.PI;
  expect(angle).toBeGreaterThan(3);
  // still its own abutment, 17° to the implant
  expect((await page.evaluate(() => window.app.implants[0].abutment))!.lib.name).toBe('Angled 17° GH3');
  expect(await tilt(page)).toBeCloseTo(17, 0);
});

test('the implant turns with a leaning library abutment, so its hex stays seated – in what 3D draws', async ({ page }) => {
  test.setTimeout(180_000);
  await libraryImplant(page, '4.5 × 10 mm');
  await page.selectOption('#ab-type', { label: 'Angled 17° GH3' });
  /**
   * Where the drawn meshes point around the implant axis (° from a fixed direction), from the vertices
   * 3D has on the graphics card: vertex 0 of both test meshes lies on their own x axis.
   */
  const drawn = () =>
    page.evaluate(() => {
      const a = window.app;
      a.view3d.render();
      const imp = a.implants[0];
      const on = (a.view3d as unknown as { uploadedPos: WeakMap<object, Float32Array> }).uploadedPos;
      const x = imp.axis as number[];
      const P = imp.center.map((c: number, k: number) => c - (x[k] * imp.length) / 2);
      const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      const cross = (p: number[], q: number[]) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
      const ref = cross(x, [0, 1, 0]);
      const side = cross(x, ref);
      const angle = (pos: Float32Array | undefined) => {
        if (!pos) return null;
        const d = [0, 1, 2].map((k) => pos[k] - P[k]);
        return (Math.atan2(dot(d, side), dot(d, ref)) * 180) / Math.PI;
      };
      return { implant: angle(on.get(imp)), abutment: angle(on.get(imp.abutment ?? {})) };
    });
  /** the difference of two directions (°, 0–180) */
  const apart = (p: number, q: number) => Math.abs(((((p - q) % 360) + 540) % 360) - 180);
  const rotate = (v: number) => page.$eval('#ab-rot', (e: HTMLInputElement, r) => ((e.value = String(r)), e.dispatchEvent(new Event('input'))), v);
  await expect.poll(async () => Object.values(await drawn()).every((v) => v !== null), { timeout: 30_000 }).toBe(true);

  // the slider: the implant turns by the same angle as the abutment, and stays seated
  await rotate(0);
  const at0 = await drawn();
  expect(apart(at0.implant!, at0.abutment!)).toBeLessThan(0.1);
  for (const r of [25, 90, 200, 355]) {
    await rotate(r);
    const d = await drawn();
    expect(apart(d.implant!, d.abutment!)).toBeLessThan(0.1);
    expect(apart(d.implant!, at0.implant!)).toBeCloseTo(Math.min(r, 360 - r), 0);
  }
  // 0° is buccal: another panoramic curve turns both
  await rotate(25);
  const before = await drawn();
  await page.evaluate(() => {
    const a = window.app;
    a.setCurve(a.curve!.ctrl.map(([x, y]: [number, number], i: number) => [x, y + i * 4]));
    a.changed();
  });
  const bent = await drawn();
  expect(apart(bent.abutment!, before.abutment!)).toBeGreaterThan(2);
  expect(apart(bent.implant!, bent.abutment!)).toBeLessThan(0.1);

  // hidden: the implant stays as it was
  await page.click('#obj-groups [data-k="abutments"]');
  expect(await page.evaluate(() => window.app.abutmentMesh(window.app.implants[0]))).toBeNull();
  expect((await drawn()).implant).toBeCloseTo(bent.implant!, 3);
  await page.click('#obj-groups [data-k="abutments"]');

  // a straight one, or none: the implant's own frame, whatever the slider says
  await page.selectOption('#ab-type', { label: 'Straight GH2' });
  const own = (await drawn()).implant!;
  await rotate(140);
  expect((await drawn()).implant).toBeCloseTo(own, 3);
  await page.selectOption('#ab-type', { label: 'None' });
  expect((await drawn()).implant).toBeCloseTo(own, 3);
});

test('planning report: the implant hex line, for a leaning library abutment only', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await libraryImplant(page, '4.5 × 10 mm');
  /** the text of the report's PDF (its compressed page streams, as drawn, line by line) */
  const reportText = async () => {
    await page.click('#btn-export-menu');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-export-report')]);
    const pdf = readFileSync((await dl.path())!);
    let out = '';
    for (let at = pdf.indexOf('stream\n'); at >= 0; at = pdf.indexOf('stream\n', at + 1)) {
      if (pdf.toString('latin1', at - 3, at) === 'end') continue;
      try {
        const page = inflateSync(pdf.subarray(at + 7, pdf.indexOf('endstream', at))).toString('latin1');
        for (const m of page.matchAll(/\((.*?)\) Tj/g)) out += `${m[1]} `;
      } catch {
        // (a stream that is not compressed text: an image)
      }
    }
    return out;
  };
  await page.selectOption('#ab-type', { label: 'Angled 17° GH3' });
  const leaning = await reportText();
  expect(leaning).toContain('Angled 17');
  expect(leaning).toContain('Implant hex Place it turned to match the planned multi-unit direction: the plan depends on it');
  await page.selectOption('#ab-type', { label: 'Straight GH2' });
  const straight = await reportText();
  expect(straight).toContain('Straight GH2');
  expect(straight).not.toContain('Implant hex');
});
