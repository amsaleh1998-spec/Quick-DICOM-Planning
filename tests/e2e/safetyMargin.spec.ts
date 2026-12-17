// The safety margin round implants: on at 1.5 mm at first; a zone round every implant (not round
// anchor pins); two implants closer than twice the margin flagged in the list, the implant's info
// and the report; switched off and resized in the Implants panel, and remembered by the browser.
import { type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { clickView, expect, openDemo, test } from './fixtures';
import { pdfText } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function twoImplants(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  for (const fx of [0.45, 0.53]) {
    await page.click('#btn-add-lower');
    await clickView(page, 'pano', fx, 0.55);
  }
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(2);
}

/** Put the second implant beside the first, parallel to it, `gap` mm apart surface to surface. */
const setGap = (page: Page, gap: number) =>
  page.evaluate((gap) => {
    const a = window.app;
    const [p, q] = a.implants;
    q.axis = [...p.axis];
    q.diameter = p.diameter;
    q.apicalDiameter = p.apicalDiameter;
    q.length = p.length;
    const F = a.frame;
    q.center = p.center.map((c: number, k: number) => c + F[0][k] * (gap + p.diameter));
    a.changed();
  }, gap);

const zones = (page: Page) => page.evaluate(() => window.app.safetyZones().length);
const conflicts = (page: Page) => page.evaluate(() => window.app.implants.map((i: unknown) => window.app.safetyConflicts(i).length));

test('safety margin: zones, overlapping margins flagged, switched off and resized, remembered', async ({ page }) => {
  test.setTimeout(240_000);
  await twoImplants(page);
  // on at 1.5 mm at first: a zone round each implant
  await expect(page.locator('#safety-on')).toBeChecked();
  await expect(page.locator('#safety-mm')).toHaveValue('1.5');
  expect(await zones(page)).toBe(2);

  // 2.5 mm apart: closer than 3 mm, both flagged
  await setGap(page, 2.5);
  await expect.poll(() => conflicts(page)).toEqual([1, 1]);
  await expect(page.locator('#implant-list .safety-warn')).toHaveCount(2);
  const second = await page.evaluate(() => window.app.implants[1].name);
  await expect(page.locator('#imp-safety')).toContainText('2.5 mm from implant');
  await expect(page.locator('#imp-safety')).toContainText('closer than 3.0 mm (the two safety margins overlap)');
  // the slices and the 3D view are drawn again with the zones in red
  await page.waitForTimeout(500);

  // the report says so
  await page.click('#btn-export-menu');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), page.click('#btn-export-report')]);
  // (its strings with their brackets unescaped)
  const pdf = pdfText(readFileSync((await dl.path())!)).replace(/\\([()\\])/g, '$1');
  expect(pdf).toContain('(Safety margin (1.5 mm))');
  expect(pdf).toContain(`from implant ${second}`);

  // 3.5 mm apart: clear
  await setGap(page, 3.5);
  await expect.poll(() => conflicts(page)).toEqual([0, 0]);
  await expect(page.locator('#implant-list .safety-warn')).toHaveCount(0);
  await expect(page.locator('#imp-safety')).toHaveCount(0);

  // a larger margin: 2 mm flags them again (3.5 < 4 mm)
  await page.fill('#safety-mm', '2');
  await page.press('#safety-mm', 'Enter');
  await expect.poll(() => page.evaluate(() => window.app.safety.mm)).toBe(2);
  await expect.poll(() => conflicts(page)).toEqual([1, 1]);
  // out of range: held to 0.1 … 10 mm
  await page.fill('#safety-mm', '25');
  await page.press('#safety-mm', 'Enter');
  await expect(page.locator('#safety-mm')).toHaveValue('10');
  await page.fill('#safety-mm', '2');
  await page.press('#safety-mm', 'Enter');

  // switched off: no zones, no flags, the size field disabled
  await page.uncheck('#safety-on');
  expect(await zones(page)).toBe(0);
  await expect.poll(() => conflicts(page)).toEqual([0, 0]);
  await expect(page.locator('#implant-list .safety-warn')).toHaveCount(0);
  await expect(page.locator('#safety-mm')).toBeDisabled();

  // an anchor pin has no zone of its own
  await page.check('#safety-on');
  await page.click('#btn-add-pin');
  await clickView(page, 'pano', 0.62, 0.5);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(3);
  expect(await zones(page)).toBe(2);

  // remembered by this browser (off and 2 mm here), not part of the plan
  await page.uncheck('#safety-on');
  await page.reload();
  await expect(page.locator('#safety-on')).not.toBeChecked();
  await expect(page.locator('#safety-mm')).toHaveValue('2');
});
