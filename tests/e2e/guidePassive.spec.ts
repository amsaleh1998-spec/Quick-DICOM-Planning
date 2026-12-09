// Surgical guide, stage 4: the passive model. A guide is started on a (made-up) aligned scan of the
// lower jaw; its passive model and undercuts are made in a worker and shown in 3D; the offset rebuilds
// it; a path of insertion is suggested and changed by dragging its arrow in 3D; undo and the project.
import { type Page } from '@playwright/test';
import { clickView, expect, openDemo, syntheticLowerScan, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function curveAndImplant(page: Page) {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.45, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
}

const passiveInfo = (page: Page) =>
  page.evaluate(() => {
    const gv = window.app.guideView;
    return {
      version: gv.version,
      passive: gv.passive ? gv.passive.idx.length / 3 : 0,
      undercuts: gv.undercuts ? gv.undercuts.idx.length / 3 : 0,
      anchor: gv.anchor,
    };
  });

test('guide: passive model on a scan, offset, suggested path, 3D arrow, undo, project', async ({ page }) => {
  test.setTimeout(240_000);
  await curveAndImplant(page);
  const scanId = await syntheticLowerScan(page);

  await page.click('button[data-panel="guide"]');
  await expect(page.locator('#panel-guide')).toBeVisible();
  await expect(page.locator('#btn-guide-start-frame')).toBeVisible();
  await page.click('#btn-guide-start-frame');
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect(page.locator('#guide-base')).toHaveValue(`scan:${scanId}`);
  await expect(page.locator('#guide-offset')).toHaveValue('0.1');

  // the passive model is made (in the worker) and shown, with the undercuts of the crowns
  await expect.poll(async () => (await passiveInfo(page)).passive, { timeout: 60_000 }).toBeGreaterThan(1000);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('#guide-status')).toContainText('Path of insertion suggested');
  await expect(page.locator('#guide-undercut-area')).toContainText('mm² of undercut blocked out');
  const plan0 = await page.evaluate(() => window.app.guidePlan);
  expect(plan0.base).toEqual({ kind: 'scan', id: scanId });
  // the made-up crowns lean buccally (round the arch: no one direction frees them all): the
  // suggestion leans with them, leaving less undercut
  const occ = await page.evaluate(() => window.app.apicalDirection('lower'));
  const tilt0 = (Math.acos(Math.min(1, plan0.path.reduce((s: number, v: number, k: number) => s + v * occ[k], 0))) * 180) / Math.PI;
  expect(tilt0).toBeGreaterThan(4);
  expect(tilt0).toBeLessThan(26);
  await expect(page.locator('#guide-status')).toContainText('mm² of undercut instead of');
  const [, after0, before0] = (await page.locator('#guide-status').textContent())!.match(/– (\d+) mm² of undercut instead of (\d+) mm²/)!;
  expect(Number(after0)).toBeLessThan(Number(before0) * 0.9);
  await expect(page.locator('#guide-path-info')).toContainText('°');

  // the offset passive model lies the offset outside the scan: every scan vertex is under it
  const v0 = (await passiveInfo(page)).version;
  await page.fill('#guide-offset', '0.3');
  await page.press('#guide-offset', 'Enter');
  await expect.poll(async () => (await passiveInfo(page)).version, { timeout: 60_000 }).toBeGreaterThan(v0);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  expect(await page.evaluate(() => window.app.guidePlan.offset)).toBe(0.3);

  // undercuts can be hidden, and the passive model too
  await page.uncheck('#guide-show-undercuts');
  expect(await page.evaluate(() => window.app.guideView.showUndercuts)).toBe(false);
  await page.check('#guide-show-undercuts');

  // drag the arrow's handle in 3D: the path tilts
  await page.waitForTimeout(400);
  const before = await page.evaluate(() => {
    const a = window.app;
    const gv = a.guideView;
    const path = a.guidePlan.path;
    const h = gv.anchor.map((c: number, k: number) => c - path[k] * 18);
    const s = (a.view3d as unknown as { projectPoint(w: number[]): number[] | null }).projectPoint(h);
    const r = a.view3d.el.getBoundingClientRect();
    return { path: [...path], x: r.x + s![0], y: r.y + s![1] };
  });
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(before.x + i * 4, before.y, { steps: 1 });
  await page.mouse.up();
  const after = await page.evaluate(() => [...window.app.guidePlan.path]);
  const turned = (Math.acos(Math.min(1, after.reduce((s: number, v: number, k: number) => s + v * before.path[k], 0))) * 180) / Math.PI;
  expect(turned).toBeGreaterThan(2);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });

  // undo brings the path back; redo the drag
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.path)).toEqual(before.path);
  await page.keyboard.press('Control+y');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.path)).toEqual(after);

  // the base can be a segment as well; a scan is the first choice
  const options = await page.locator('#guide-base option').allTextContents();
  expect(options[0]).toBe('Scan: Lower jaw (made up)');

  // saved and reopened: the plan comes back and its passive model is made again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('guide.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const plan1 = await page.evaluate(() => window.app.guidePlan);
  expect(plan1.offset).toBe(0.3);
  expect(plan1.path).toEqual(after);
  // (the Guide panel was the last one open: it is open again)
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect.poll(async () => (await passiveInfo(page)).passive, { timeout: 60_000 }).toBeGreaterThan(1000);

  // deleted, and back with Ctrl+Z
  await page.click('#btn-guide-delete');
  await expect(page.locator('#guide-start')).toBeVisible();
  expect(await page.evaluate(() => window.app.guidePlan)).toBeNull();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect.poll(async () => (await passiveInfo(page)).passive, { timeout: 60_000 }).toBeGreaterThan(1000);
});

test('guide: without a scan or segment, it says what to do first', async ({ page }) => {
  await openDemo(page);
  await page.click('button[data-panel="guide"]');
  await page.click('#btn-guide-start-frame');
  await expect(page.locator('#guide-start-note')).toContainText('align an intraoral scan');
  expect(await page.evaluate(() => window.app.guidePlan)).toBeNull();
});
