// Automatic alignment of a scan: an unnamed scan of the demo's lower jaw, turned and moved like a
// scanner's file, finds its jaw and its place by its teeth – and a surface without teeth does not.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { demoLowerJaw } from '../../src/demoJaw';
import { stlBytes } from '../../src/stl';
import { applyV, axisAngle, fromRot } from '../../src/affine';
import { expect, openDemo, test } from './fixtures';
import type { Vec3 } from '../../src/math';

/** the scanner's coordinates: turned right over and far away */
const M = fromRot(axisAngle([0.48, 0.6, 0.64], 2.3), [-80, 35, 140]);

function file(name: string, tris: Float32Array): string {
  const dir = join(tmpdir(), `qdp-e2e-align-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, stlBytes(tris, name));
  return p;
}
const jaw = demoLowerJaw();
async function scanFile(name: string) {
  const { pos, idx } = await jaw;
  const t = new Float32Array(idx.length * 3);
  idx.forEach((v, i) => t.set(applyV(M, [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]), i * 3));
  return file(name, t);
}
async function importScan(page: Page, path: string) {
  await page.click('[data-panel="scans"]');
  await page.setInputFiles('#scan-input', path);
  await expect(page.locator('.scan-place')).toBeVisible({ timeout: 30_000 });
}
/** how far (at most) the scan's points are from where they belong (mm) */
async function offBy(page: Page): Promise<number> {
  const T: number[] = await page.evaluate(() => window.app.scans.at(-1)!.transform);
  const { pos } = await jaw;
  let worst = 0;
  for (let i = 0; i < pos.length; i += 3000) {
    const p: Vec3 = [pos[i], pos[i + 1], pos[i + 2]];
    const q = applyV(T, applyV(M, p));
    worst = Math.max(worst, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
  }
  return worst;
}

test('a scan is aligned automatically: its jaw and its place found by its teeth', async ({ page }) => {
  test.setTimeout(240_000);
  await openDemo(page);
  // (the name says the wrong jaw)
  await importScan(page, await scanFile('upper 1.stl'));
  await expect(page.locator('.scan-place input[value="auto"]')).toBeChecked();
  await page.click('.scan-place #pl-go');
  await expect(page.locator('#sa-result')).toContainText('lower jaw found', { timeout: 150_000 });
  await expect(page.locator('#sa-result')).toContainText('This is the lower jaw, not the upper jaw as its type says');
  await expect(page.locator('#sa-help')).toContainText('Matching teeth: ');
  // not kept before it is accepted
  expect(await page.evaluate(() => window.app.scans.at(-1)!.transform)).toBeNull();
  await page.click('#sa-accept');
  await expect(page.locator('.scan-align')).toBeHidden();
  // on the right teeth, to well within a tooth. (Not closer: the demo CBCT's teeth are plain blobs without the
  // scan's cusps, so the two have no exact fit – tests/unit/autoAlign.test.ts measures the accuracy.)
  expect(await offBy(page)).toBeLessThan(3.5);
  expect(await page.evaluate(() => { const s = window.app.scans.at(-1)!; return [s.kind, s.name, s.placement!.method]; })).toEqual(['lower', 'Lower jaw', 'auto']);
  await expect(page.locator('#scan-info')).toContainText('aligned automatically');
  // one undo step
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => { const s = window.app.scans.at(-1); return s ? !!s.transform : false; })).toBe(false);
});

test('without teeth to go by it says so and offers points; other tabs stop it', async ({ page }) => {
  test.setTimeout(240_000);
  await openDemo(page);
  // a flat, slightly wavy sheet
  const t: number[] = [];
  const z = (x: number, y: number) => 0.4 * Math.sin(x / 5) + 0.3 * Math.cos(y / 4);
  for (let x = 0; x < 60; x++)
    for (let y = 0; y < 50; y++) for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) t.push(x + a, y + b, z(x + a, y + b));
  await importScan(page, file('sheet.stl', Float32Array.from(t)));
  await page.click('.scan-place #pl-go');
  await expect(page.locator('#sa-help')).toContainText('No teeth to go by', { timeout: 150_000 });
  await expect(page.locator('#sa-accept')).toBeHidden();
  await page.click('#sa-by-hand');
  await expect(page.locator('#sa-help')).toContainText('Click a point on the scan', { timeout: 60_000 });
  // running, then Points: it stops, and the CBCT surface chosen there is shown
  await page.click('.sa-tabs [data-mode="auto"]');
  await page.click('#sa-match');
  await page.click('.sa-tabs [data-mode="points"]');
  await expect(page.locator('#sa-help')).toContainText('Click a point on the scan', { timeout: 90_000 });
  await expect(page.locator('#sa-target')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.scan-align')).toBeHidden();
  expect(await page.evaluate(() => window.app.scans.at(-1)!.transform)).toBeNull();
});
