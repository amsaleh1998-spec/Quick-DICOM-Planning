// Scans → Align without teeth, on a made-up case: the gingiva on the CBCT, the denture on the
// gingiva, the lower jaw with the denture; undo, adjusting by hand, fine-tuning, saved and reopened.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { makeTestSeries } from '../../scripts/make-test-dicom.mjs';
import { Affine, applyV, axisAngle, fromRot } from '../../src/affine';
import type { Vec3 } from '../../src/math';
import { stlBytes } from '../../src/stl';
import { SIZE, Tri, ctAt, dentureScan, gingivaScan, gumZ, lowerScan, offRidge } from '../unit/edentulous';
import { expect, openDemo, test } from './fixtures';

/** the gingiva is one scanner session, the denture and the lower jaw another */
const A = fromRot(axisAngle([0.48, 0.6, 0.64], 2.3), [-80, 35, 140]);
const B = fromRot(axisAngle([-0.6, 0, 0.8], 1.9), [12, -60, 33]);
const H = 0.5;
let ct: string[];
let scans: string[];

test.beforeAll(() => {
  const dir = join(tmpdir(), `qdp-gingiva-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const file = (name: string, data: Uint8Array) => {
    const p = join(dir, name);
    writeFileSync(p, data);
    return p;
  };
  ct = makeTestSeries({
    cols: SIZE[0] / H, rows: SIZE[1] / H, slices: SIZE[2] / H, ps: H, dz: H, prefix: 'E', uid: '1.2.826.0.1.3680043.8.498.91', description: 'Made-up maxilla',
    voxel: ctAt,
  } as unknown as Parameters<typeof makeTestSeries>[0]).map((s) => file(s.name, s.data));
  const stl = (name: string, t: Tri) => {
    const tris = new Float32Array(t.idx.length * 3);
    t.idx.forEach((v, i) => tris.set(t.pos.subarray(v * 3, v * 3 + 3), i * 3));
    return file(name, stlBytes(tris, name));
  };
  scans = [stl('UpperJawScan.stl', gingivaScan(A)), stl('UpperJawDentureScan.stl', dentureScan(B)), stl('LowerJawScan.stl', lowerScan(B))];
});

const transforms = (page: Page) => page.evaluate(() => window.app.scans.map((s: { transform: number[] | null }) => s.transform));
/** the farthest (mm) a place on the gums ends up from where it belongs */
function off(T: Affine | null, toFile: Affine): number {
  if (!T) return Infinity;
  let worst = 0;
  for (let x = 14; x <= 60; x += 4)
    for (let y = 16; y <= 54; y += 4) {
      if (offRidge(x, y) > 3) continue;
      const p: Vec3 = [x, y, gumZ(x, y)];
      const q = applyV(T, applyV(toFile, p));
      worst = Math.max(worst, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
    }
  return worst;
}

async function open(page: Page) {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await page.goto('./');
  await page.setInputFiles('#file-input', ct);
  await page.waitForFunction(() => !!window.app.vol);
  await page.click('button[data-panel="scans"]');
  await page.click('#btn-no-teeth');
  await expect(page.locator('#btn-gingiva-align')).toBeDisabled();
}

test('the Scans panel offers three ways: with teeth, dual scan, without teeth – the last says what it is for', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('2');
  await page.click('button[data-panel="scans"]');
  const ways = page.locator('#scans-home .dual-box:not(#demo-scan-box)');
  await expect(ways.locator('.dual-head b')).toHaveText(['Scan with teeth', 'Dual scan', 'Align without teeth']);
  await expect(ways.nth(2)).toContainText('An alternative to the dual scan, for quick planning');
  await expect(ways.nth(2)).toContainText('The accuracy is not guaranteed');
  await expect(ways.nth(2)).toContainText('only for a fully edentulous upper jaw');

  // no password; the same said again where it is used
  await page.click('#btn-no-teeth');
  await expect(page.locator('#gingiva-main')).toBeVisible();
  await expect(page.locator('#scans-home')).toBeHidden();
  const about = page.locator('#gingiva-about');
  await expect(about).toContainText('For quick planning only: the accuracy is not guaranteed');
  await expect(about).toContainText('alternative to the dual scan protocol');
  await expect(about).toContainText('For now only for a fully edentulous upper jaw');
  expect(await page.evaluate(() => window.app.mode)).toBe('mpr');

  // back to the scans, in ② Plan where it was opened
  await page.click('#btn-gingiva-back');
  await expect(page.locator('#scans-home')).toBeVisible();
  await expect(page.locator('#gingiva-main')).toBeHidden();
  expect(await page.evaluate(() => window.app.mode)).toBe('plan');

  // while it is closed, a scan is asked about as ever
  await page.setInputFiles('#scan-input', scans[0]);
  await expect(page.locator('.scan-place')).toBeVisible({ timeout: 30_000 });
});

test('a jaw without teeth: gingiva on the CBCT, denture on the gingiva, lower jaw with the denture', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  await page.setInputFiles('#scan-input', scans);
  // each is what its name says; nothing is asked
  await expect(page.locator('#gingiva-gum option:checked')).toHaveText('Upper gingiva', { timeout: 30_000 });
  await expect(page.locator('#gingiva-denture option:checked')).toHaveText('Upper denture');
  await expect(page.locator('#gingiva-follow input')).toBeChecked();
  await expect(page.locator('.scan-place')).toHaveCount(0);

  // cancelling leaves everything as it was
  await page.click('#btn-gingiva-align');
  await page.click('#btn-gingiva-cancel');
  await expect(page.locator('#btn-gingiva-align')).toBeEnabled();
  expect(await transforms(page)).toEqual([null, null, null]);

  await page.click('#btn-gingiva-align');
  await expect(page.locator('#gingiva-busy')).toBeVisible();
  await expect(page.locator('#gingiva-result')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('#gingiva-msg')).toBeHidden();
  await expect(page.locator('#gingiva-fits')).toContainText('% within 0.5 mm of the gum–air edge');
  await expect(page.locator('#gingiva-fits')).toContainText('% within 0.5 mm of the gingiva');
  await expect(page.locator('#gingiva-fits')).toContainText('placed with the denture');
  const [gum, denture, lower] = await transforms(page);
  expect(off(gum, A)).toBeLessThan(0.6);
  expect(off(denture, B)).toBeLessThan(0.8);
  expect(lower).toEqual(denture);

  // checked in the slices: the three of them through the palate
  await page.click('#btn-gingiva-check');
  await expect(page.locator('#gingiva-main')).toBeVisible();
  const X = await page.evaluate(() => window.app.X);
  expect(Math.hypot(X[0] - 37, X[1] - 35)).toBeLessThan(6);
  expect(await page.evaluate(() => window.app.mode)).toBe('mpr');

  // by hand: all move together; undone in one step
  await page.click('#gingiva-hand summary');
  await page.click('#gingiva-pad [data-move="2,1"]');
  let now = await transforms(page);
  for (const [k, T] of [gum, denture, lower].entries()) expect(now[k][11] - T[11]).toBeCloseTo(0.25, 5);
  await expect(page.locator('#gingiva-fits')).toContainText('adjusted by hand');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await transforms(page))[0][11]).toBeCloseTo(gum[11], 5);

  // ⟲ turns the way it shows on screen: the patient's left (on the right) up in the coronal and axial slices,
  // the back up in the sagittal one
  for (const [k, row, col, up] of [[1, 2, 0, 1], [2, 1, 0, -1], [0, 2, 1, 1]]) {
    const a = (await transforms(page))[0];
    await page.click(`#gingiva-pad [data-turn="${k},1"]`);
    const b = (await transforms(page))[0];
    // (the turn itself: after · before⁻¹)
    const turn = [0, 1, 2].reduce((s, i) => s + b[row * 4 + i] * a[col * 4 + i], 0);
    expect(turn * up).toBeCloseTo(Math.sin(Math.PI / 360), 4);
    await page.click(`#gingiva-pad [data-turn="${k},-1"]`);
  }

  // a few steps off, then fine-tuned on the CBCT: back in place, the denture still on the gingiva
  for (let i = 0; i < 6; i++) await page.click('#gingiva-pad [data-move="2,-1"]');
  await page.click('#gingiva-pad [data-turn="1,1"]');
  await page.click('#btn-gingiva-tune');
  await expect(page.locator('#gingiva-fits')).toContainText('% within 0.5 mm of the gum–air edge', { timeout: 60_000 });
  now = await transforms(page);
  expect(off(now[0], A)).toBeLessThan(0.6);
  expect(off(now[1], B)).toBeLessThan(0.8);
  expect(now[2]).toEqual(now[1]);

  // kept in the project
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('no-teeth.qdp');
  await dl.saveAs(file);
  await page.reload();
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.scans?.length === 3, null, { timeout: 60_000 });
  // (on a panel that earlier versions of the app know too: the scans)
  await expect(page.locator('#panel-scans')).toBeVisible();
  await expect(page.locator('#scan-list li')).toHaveCount(3);
  const again = await transforms(page);
  again.flat().forEach((v: number, i: number) => expect(v).toBeCloseTo(now.flat()[i], 6));
});

test('a jaw without teeth: one undo step; a scan that is no gingiva is not placed', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  await page.setInputFiles('#scan-input', scans);
  await expect(page.locator('#gingiva-gum option')).toHaveCount(4, { timeout: 30_000 });
  await page.waitForTimeout(600); // (adding the last one is a step of its own)
  // the lower jaw chosen as the gingiva
  await page.selectOption('#gingiva-gum', { label: 'Lower jaw' });
  await page.selectOption('#gingiva-denture', '');
  await page.click('#btn-gingiva-align');
  await expect(page.locator('#gingiva-msg')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('#gingiva-msg')).toHaveText(/not found in this CBCT|only loosely/);
  if ((await transforms(page)).some(Boolean)) await page.keyboard.press('Control+z');
  await expect.poll(() => transforms(page)).toEqual([null, null, null]);

  await page.selectOption('#gingiva-gum', { label: 'Upper gingiva' });
  await page.selectOption('#gingiva-denture', { label: 'Upper denture' });
  await page.click('#btn-gingiva-align');
  await expect.poll(async () => (await transforms(page)).every(Boolean), { timeout: 120_000 }).toBe(true);
  await page.keyboard.press('Control+z');
  await expect.poll(() => transforms(page)).toEqual([null, null, null]);
});

test('a jaw without teeth and without a gingiva scan: the denture on the CBCT by its fitting surface', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  await page.setInputFiles('#scan-input', scans.slice(1));
  await expect(page.locator('#gingiva-denture option:checked')).toHaveText('Upper denture', { timeout: 30_000 });
  await expect(page.locator('#gingiva-gum option:checked')).toHaveText('Not scanned');
  await expect(page.locator('#gingiva-direct')).toBeVisible();
  await expect(page.locator('#gingiva-follow input')).toBeChecked();
  await page.waitForTimeout(600); // (adding the last one is a step of its own)
  await page.click('#btn-gingiva-align');
  await expect(page.locator('#gingiva-fits')).toContainText('% within 0.5 mm of the gum–air edge', { timeout: 120_000 });
  await expect(page.locator('#gingiva-msg')).toBeHidden();
  const [denture, lower] = await transforms(page);
  expect(off(denture, B)).toBeLessThan(0.7);
  expect(lower).toEqual(denture);

  // moved by hand together, and fine-tuned from there
  await page.click('#gingiva-hand summary');
  for (let i = 0; i < 6; i++) await page.click('#gingiva-pad [data-move="2,-1"]');
  let now = await transforms(page);
  expect(now[0][11] - denture[11]).toBeCloseTo(-1.5, 5);
  expect(now[1]).toEqual(now[0]);
  await page.click('#btn-gingiva-tune');
  await expect(page.locator('#gingiva-fits')).toContainText('% within 0.5 mm of the gum–air edge', { timeout: 60_000 });
  now = await transforms(page);
  expect(off(now[0], B)).toBeLessThan(0.7);
  now[0].forEach((v: number, i: number) => expect(now[1][i]).toBeCloseTo(v, 6));
});

test('a jaw without teeth: the gingiva left out by choice though it was scanned', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  await page.setInputFiles('#scan-input', scans);
  await expect(page.locator('#gingiva-gum option')).toHaveCount(4, { timeout: 30_000 });
  await page.selectOption('#gingiva-gum', '');
  await expect(page.locator('#gingiva-gum option:checked')).toHaveText('Not scanned');
  await page.click('#btn-gingiva-align');
  await expect(page.locator('#gingiva-result')).toBeVisible({ timeout: 120_000 });
  const [gum, denture, lower] = await transforms(page);
  expect(gum).toBeNull();
  expect(off(denture, B)).toBeLessThan(0.7);
  expect(lower).toEqual(denture);
});
