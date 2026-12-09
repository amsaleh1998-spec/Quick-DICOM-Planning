// The surgical guide on the demo's lower-jaw scan: export with a fit offset per sleeve, and calibration pieces. A library
// sleeve's calibration piece is exported from the library (its seats measured from the file: nominal
// + each offset); the guide is exported with an offset per sleeve – recorded in the file's name, its
// note, the plan and the report, remembered in this browser (also as a named set) – and measured
// from the file: watertight, its seat on the planned axis at nominal + offset.
import { type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expect, openGuide, test } from './fixtures';
import { buildStatus, goStep, pdfText, planWithSleeves } from './guideHelpers';
import { readZip } from '../../src/zip';
import { readStl } from '../../src/meshio';
import { checkEdges } from '../../src/guide/engine/export';
import { SUGGESTED_RANGE, calibrationLayout, offsetRange } from '../../src/guide/engine/calibration';
import type { Vec3 } from '../../src/math';
import { affDir, affPoint, angleDeg, fitCylinder, lineDistance, pointsOn } from '../unit/measure';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

const offsetValues = (page: Page) => page.locator('.modal.guide-export .gx-off').evaluateAll((es) => (es as HTMLInputElement[]).map((e) => e.value));

async function download(page: Page, click: () => Promise<unknown>) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), click()]);
  const buf = readFileSync((await dl.path())!);
  return { name: dl.suggestedFilename(), files: await readZip(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer) };
}

/** A bore measured from a file: Ø, how far its axis is from the planned one, the angle between them. */
function measure(pos: Float32Array, a: Vec3, d: Vec3, r: number, t0: number, t1: number) {
  const pts = pointsOn(pos, a, d, r, t0, t1);
  const f = fitCylinder(pts, a, d, r);
  const top: Vec3 = [a[0] + d[0] * t1, a[1] + d[1] * t1, a[2] + d[2] * t1];
  return { n: pts.length, diameter: 2 * f.r, pos: Math.max(lineDistance(a, f.a, f.d), lineDistance(top, f.a, f.d)), angle: angleDeg(f.d, d) };
}

test('guide export: calibration piece from the library, offsets per sleeve, recorded and remembered, measured from the files', async ({ page }) => {
  test.setTimeout(420_000);
  await planWithSleeves(page);
  // (the guide module is unlocked first: its calibration pieces are part of it)
  await openGuide(page);
  await page.click('button[data-panel="implants"]');

  // ---- a calibration piece for a library sleeve, from the library
  await page.evaluate(() => ((document.getElementById('lib-box') as HTMLDetailsElement).open = true));
  await page.locator('#btn-lib-calibration').scrollIntoViewIfNeeded();
  await page.click('#btn-lib-calibration');
  const cal = page.locator('.modal.guide-cal');
  await expect(cal).toBeVisible({ timeout: 30_000 });
  await expect(cal).toContainText('not for clinical use');
  const opt = await page.locator('#gc-seat option').evaluateAll((os) => (os as HTMLOptionElement[]).find((o) => o.textContent!.includes('Guided 5.0'))!.value);
  await page.selectOption('#gc-seat', opt);
  // the suggested range: −0.10 to +0.20 in steps of 0.05
  await expect(page.locator('#gc-offsets')).toContainText('7 seats: -0.10 (Ø5.70), -0.05 (Ø5.75), 0.00 (Ø5.80)');
  await expect(cal).toContainText('Print it exactly as you print guides');
  const c = await download(page, () => page.click('#gc-go'));
  expect(c.name).toBe('calibration_Guided-5.0_-0.10_to_+0.20.zip');
  const stl = c.files.get('calibration_Guided-5.0_-0.10_to_+0.20.stl')!;
  const txt = new TextDecoder().decode(c.files.get('calibration_Guided-5.0_-0.10_to_+0.20_instructions.txt')!);
  expect(txt).toContain('not for clinical use');
  expect(txt).toContain('on the DIAMETER');
  expect(txt).toContain('Print it exactly as you print guides');
  expect(new TextDecoder().decode(stl.slice(0, 80))).toContain('DEMO AND EDUCATION ONLY, NOT FOR CLINICAL USE');
  await expect(page.locator('#status-msg')).toContainText(', watertight');
  await expect(page.locator('#status-msg')).not.toContainText('not watertight');
  {
    const m = readStl(stl.buffer.slice(stl.byteOffset, stl.byteOffset + stl.byteLength) as ArrayBuffer);
    expect(checkEdges(m.idx)).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    // the seats where the piece puts them, each nominal (the sleeve's outer Ø 5.8) + its offset
    const offsets = offsetRange(SUGGESTED_RANGE.from, SUGGESTED_RANGE.to, SUGGESTED_RANGE.step);
    const L = calibrationLayout({ name: 'Guided 5.0', seat: 5.8, outer: 8.2, height: 5 }, offsets);
    const res = L.seats.map((s) => measure(m.pos, s.a, s.d, s.r, 0.3, 4.7));
    res.forEach((r, i) => {
      expect(r.n).toBeGreaterThan(100);
      expect(Math.abs(r.diameter - (5.8 + offsets[i]))).toBeLessThan(0.02);
      expect(r.pos).toBeLessThan(0.02);
      expect(r.angle).toBeLessThan(0.1);
    });
    console.log(`calibration piece (browser): ${m.idx.length / 3} triangles, watertight; seats ${res.map((r, i) => `${offsets[i]}: Ø${r.diameter.toFixed(4)}`).join(', ')}`);
  }

  // ---- the guide
  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  await page.click('#btn-export-menu');
  await page.click('#btn-export-guide');
  const dlg = page.locator('.modal.guide-export');
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  await expect(dlg).toContainText('not for clinical use');
  await expect(dlg).toContainText("on the seat's diameter");
  // every kind of sleeve in the guide, each with its own offset (0 the first time)
  const rows = dlg.locator('tr[data-key]');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Guided 5.0');
  await expect(rows.nth(0)).toContainText('implant sleeve');
  await expect(rows.nth(1)).toContainText('Pin sleeve 2.0');
  await expect(rows.nth(1)).toContainText('pin sleeve');
  await expect.poll(() => offsetValues(page)).toEqual(['0.00', '0.00']);
  await rows.nth(0).locator('.gx-off').fill('0.1');
  await rows.nth(1).locator('.gx-off').fill('0.05');
  await expect(rows.nth(0).locator('.gx-res')).toHaveText('5.90');
  await expect(rows.nth(1).locator('.gx-res')).toHaveText('3.65');
  // an offset out of range is refused
  await rows.nth(1).locator('.gx-off').fill('0.9');
  await expect(page.locator('#gx-go')).toBeDisabled();
  await rows.nth(1).locator('.gx-off').fill('0.05');
  await expect(page.locator('#gx-go')).toBeEnabled();
  // a named set
  await page.fill('#gx-set-name', 'Printer A + resin B (made up)');
  await page.click('#gx-set-save');
  await expect(page.locator('#gx-set')).toHaveValue('Printer A + resin B (made up)');
  const g = await download(page, () => page.click('#gx-go'));
  expect(g.name).toMatch(/_surgical-guide\.zip$/);
  const stlName = [...g.files.keys()].find((n) => n.endsWith('.stl'))!;
  expect(stlName).toMatch(/_surgical-guide_Guided-5\.0\+0\.10_Pin-sleeve-2\.0\+0\.05\.stl$/);
  const note = new TextDecoder().decode(g.files.get('surgical-guide-note.txt')!);
  expect(note).toContain('not for clinical use');
  expect(note).toContain('Guided 5.0 (implant sleeve): nominal Ø5.80, offset +0.10, exported Ø5.90');
  expect(note).toContain('Pin sleeve 2.0 (pin sleeve): nominal Ø3.60, offset +0.05, exported Ø3.65');
  await expect(page.locator('#status-msg')).toContainText(', watertight');
  await expect(page.locator('#status-msg')).not.toContainText('not watertight');
  const gstl = g.files.get(stlName)!;
  // (the made-up CBCT has no DICOM patient position: the file is in the CBCT's coordinates, no SPACE=LPS)
  const hasLps = await page.evaluate(() => !!window.app.vol.info.patientAffine);
  expect(new TextDecoder().decode(gstl.slice(0, 80))).toMatch(hasLps ? /^SPACE=LPS DEMO AND EDUCATION ONLY, NOT FOR CLINICAL USE/ : /^DEMO AND EDUCATION ONLY, NOT FOR CLINICAL USE; surgical guide/);
  // measured from the file (in the coordinates it was exported in): watertight, each seat on its planned axis at nominal + offset
  const geo: { affine: number[]; tubes: { a: number[]; d: number[]; inner: number; height: number }[] } = await page.evaluate(() => {
    const a = window.app;
    return {
      affine: (a.vol.info.patientAffine as number[] | null) ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      tubes: a.implants.map((i: { center: number[]; axis: number[]; length: number; pin?: { depth: number }; tube: { inner: number; height: number; offset: number } }) => {
        // the tube's bottom: from the platform (an implant) or where a pin enters the bone, along up (−axis)
        const up = i.axis.map((x) => -x);
        const ref = i.pin ? i.center.map((c, k) => c + (i.axis[k] * i.length) / 2 - i.axis[k] * i.pin!.depth) : i.center.map((c, k) => c - (i.axis[k] * i.length) / 2);
        return { a: ref.map((c, k) => c + up[k] * i.tube.offset), d: up, inner: i.tube.inner, height: i.tube.height };
      }),
    };
  });
  {
    const m = readStl(gstl.buffer.slice(gstl.byteOffset, gstl.byteOffset + gstl.byteLength) as ArrayBuffer);
    expect(checkEdges(m.idx)).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    const offs = [0.1, 0.05];
    const res = geo.tubes.map((t, i) => {
      const a = affPoint(geo.affine, t.a as Vec3), d = affDir(geo.affine, t.d as Vec3);
      return measure(m.pos, a, d, (t.inner + offs[i]) / 2, 0.3, t.height - 0.3);
    });
    res.forEach((r, i) => {
      expect(r.n).toBeGreaterThan(50);
      expect(Math.abs(r.diameter - (geo.tubes[i].inner + offs[i]))).toBeLessThan(0.02);
      expect(r.pos).toBeLessThan(0.02);
      expect(r.angle).toBeLessThan(0.1);
    });
    console.log(`guide (browser): ${m.idx.length / 3} triangles, watertight; seats ${res.map((r, i) => `Ø${r.diameter.toFixed(4)} (planned ${(geo.tubes[i].inner + offs[i]).toFixed(2)}), axis ≤ ${r.pos.toExponential(1)} mm, ${r.angle.toExponential(1)}°`).join('; ')}`);
  }
  // the plan keeps the nominal sleeves, and records the export
  expect(await page.evaluate(() => window.app.implants.map((i: { tube: { inner: number } }) => i.tube.inner))).toEqual([5.8, 3.6]);
  const rec = await page.evaluate(() => window.app.guidePlan.exports);
  expect(rec).toHaveLength(1);
  expect(rec[0].file).toBe(stlName);
  expect(rec[0].seats.map((s: { name: string; offset: number }) => [s.name, s.offset])).toEqual([
    ['Guided 5.0', 0.1],
    ['Pin sleeve 2.0', 0.05],
  ]);

  // ---- next time (from the last step): the offsets are remembered, the set is there
  await goStep(page, 5);
  await expect(page.locator('#guide-summary')).toContainText('Last exported');
  await page.click('#btn-guide-export');
  await expect(dlg).toBeVisible();
  await expect.poll(() => offsetValues(page)).toEqual(['0.10', '0.05']);
  await rows.nth(0).locator('.gx-off').fill('0');
  await expect(page.locator('#gx-set option')).toContainText(['Printer A + resin B (made up)']);
  await page.selectOption('#gx-set', 'Printer A + resin B (made up)');
  await expect.poll(() => offsetValues(page)).toEqual(['0.10', '0.05']);
  // a calibration piece for a seat of the guide, from its row: that seat chosen
  await rows.nth(1).locator('.gx-cal').click();
  await expect(cal).toBeVisible();
  await expect(page.locator('#gc-seat option:checked')).toContainText('In the guide: Pin sleeve 2.0');
  await expect(page.locator('#gc-seat-info')).toContainText('Seat Ø3.60 mm in a tube Ø');
  await page.keyboard.press('Escape');
  await expect(cal).toHaveCount(0);

  // ---- the report has the guide and the offsets it was exported with
  await page.click('#btn-export-menu');
  const [rep] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.click('#btn-export-report')]);
  const pdf = pdfText(readFileSync((await rep.path())!));
  expect(pdf).toContain('(Surgical guide)');
  expect(pdf).toContain('offset +0.10 mm on the diameter, exported ');
  expect(pdf).toContain('offset +0.05 mm on the diameter, exported ');
});
