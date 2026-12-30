// Guide tubes (surgical guide, stage 1): a tube on an implant's axis – its size and its distance
// from the platform to its bottom – drawn in every view, listed under Objects, undone, warned about
// when it runs into another tube or the scan, exported as STL, in the report, saved with the project.
import { type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { constants as zlibConstants, inflateSync } from 'node:zlib';
import { clickView, expect, openDemo, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function implantWithTube(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.6);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.locator('#tube-box > summary').click();
  await page.check('#tube-on');
}

/** The text of a PDF's (compressed) content streams. */
export function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  let out = '';
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    try {
      out += inflateSync(buf.subarray(start, end), { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString('latin1');
    } catch {
      /* not deflated (images …) */
    }
    re.lastIndex = end + 'endstream'.length;
  }
  return out;
}

const tube = (page: Page, i = 0) => page.evaluate((i) => window.app.implants[i].tube, i);

test('a guide tube: size and platform distance, every view, Objects, undo, STL, report, project', async ({ page }) => {
  test.setTimeout(240_000);
  await implantWithTube(page);
  expect(await tube(page)).toEqual({ inner: 2.2, outer: 5, height: 5, offset: 5 });
  // which end the distance goes to is said in the panel
  await expect(page.locator('#tube-fields')).toContainText('to the bottom of the tube');
  await expect(page.locator('label[for="tube-offset"]')).toHaveText('Platform → bottom');
  await page.fill('#tube-offset', '6');
  await page.press('#tube-offset', 'Enter');
  await page.fill('#tube-inner', '2.4');
  await page.press('#tube-inner', 'Enter');
  expect(await tube(page)).toEqual({ inner: 2.4, outer: 5, height: 5, offset: 6 });
  // on the axis, its bottom 6 mm above the platform
  const geo = await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants[0];
    const P = imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2);
    const m = a.tubeMesh(imp)!;
    // the lowest vertex along the coronal direction, and the furthest from the axis
    let lo = Infinity, rmax = 0;
    for (let i = 0; i < m.pos.length; i += 3) {
      const q = [m.pos[i] - P[0], m.pos[i + 1] - P[1], m.pos[i + 2] - P[2]];
      const h = -(q[0] * imp.axis[0] + q[1] * imp.axis[1] + q[2] * imp.axis[2]);
      lo = Math.min(lo, h);
      rmax = Math.max(rmax, Math.hypot(q[0] + h * imp.axis[0], q[1] + h * imp.axis[1], q[2] + h * imp.axis[2]));
    }
    return { lo, rmax, parts: a.allParts().filter((c: { kind: string }) => c.kind === 'tube').length };
  });
  expect(geo.lo).toBeCloseTo(6, 4);
  expect(geo.rmax).toBeCloseTo(2.5, 4);
  expect(geo.parts).toBe(1);

  // the Objects list: hide and show it
  await expect(page.locator('#objects')).toContainText('Guide tube');
  const id = await page.evaluate(() => window.app.implants[0].id);
  await page.click(`#obj-groups [data-k="tube${id}"]`);
  expect(await page.evaluate(() => window.app.tubeMesh(window.app.implants[0]))).toBeNull();
  await page.click(`#obj-groups [data-k="tube${id}"]`);
  expect(await page.evaluate(() => !!window.app.tubeMesh(window.app.implants[0]))).toBe(true);

  // undo: the bore, the distance, then the tube itself
  await page.keyboard.press('Control+z');
  expect((await tube(page))!.inner).toBe(2.2);
  await page.keyboard.press('Control+z');
  expect((await tube(page))!.offset).toBe(5);
  await page.keyboard.press('Control+z');
  expect((await tube(page)) ?? null).toBeNull();
  await page.keyboard.press('Control+Shift+z');
  expect(await tube(page)).toEqual({ inner: 2.2, outer: 5, height: 5, offset: 5 });

  // a second implant 3 mm beside it, with a tube: the two run into each other
  await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants[0];
    const F = a.frame;
    const b = JSON.parse(JSON.stringify(imp));
    b.id = imp.id + 100;
    b.name = 'B';
    b.center = imp.center.map((c: number, k: number) => c + 3 * F[0][k]);
    a.implants.push(b);
    a.changed();
  });
  await expect(page.locator('#tube-warn')).toContainText('runs into the guide tube of B');
  await expect(page.locator('#tube-badge')).toBeVisible();
  // (the list's tube warning; the two implants also stand inside each other's safety margin)
  await expect(page.locator('#implant-list li').first().locator('.warn[title^="Its guide tube"]')).toHaveCount(1);
  await expect(page.locator('#implant-list li').first().locator('.safety-warn')).toHaveCount(1);
  // apart again: no warning
  await page.evaluate(() => {
    const a = window.app;
    const b = a.implants[1];
    b.center = b.center.map((c: number, k: number) => c + 4 * a.frame[0][k]);
    a.changed();
  });
  await expect(page.locator('#tube-warn')).toBeHidden();

  // a scan through the tube: it would sit on the scan – warned
  await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants[0];
    const c = imp.center.map((v: number, k: number) => v - imp.axis[k] * (imp.length / 2 + 7));
    a.scans.push({
      id: 99,
      name: 'Lower jaw',
      kind: 'lower',
      fileName: 'lower.stl',
      mesh: { pos: Float32Array.from([...c, c[0] + 9, c[1], c[2], c[0], c[1] + 9, c[2]]), idx: new Uint32Array([0, 1, 2]), col: null },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      placement: { method: 'original' },
      color: [178, 210, 242],
      vertexColors: false,
      opacity: 1,
      visible: true,
    });
    a.changed();
  });
  await expect(page.locator('#tube-warn')).toContainText('the scan “Lower jaw”');
  await page.evaluate(() => {
    window.app.scans.pop();
    window.app.changed();
  });
  await expect(page.locator('#tube-warn')).toBeHidden();

  // STL export: the tube is listed
  await page.click('#btn-export-menu');
  await page.click('#btn-export-stl');
  await expect(page.locator('.modal-backdrop')).toContainText('Guide tube on');
  await page.keyboard.press('Escape');

  // the report has its tube
  await page.click('#btn-export-menu');
  const [rep] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.click('#btn-export-report')]);
  const pdf = pdfText(readFileSync((await rep.path())!));
  expect(pdf).toContain('(Guide tube)');
  expect(pdf).toContain('(Bore diameter)');

  // saved and reopened with the project
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('tube.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.implants.length === 2, null, { timeout: 60_000 });
  expect(await tube(page)).toEqual({ inner: 2.2, outer: 5, height: 5, offset: 5 });
  expect(await page.evaluate(() => !!window.app.tubeMesh(window.app.implants[0]))).toBe(true);
});
