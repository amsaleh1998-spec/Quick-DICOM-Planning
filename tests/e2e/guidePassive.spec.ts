// Step 1 of the guide, on the demo's lower-jaw scan: the passive model and its undercuts are made in
// a worker and shown in 3D; the offset rebuilds it; a path of insertion is suggested, set from the
// view, and dragged by its arrow in 3D with the undercuts following it live; undo; the project.
import { type Page } from '@playwright/test';
import { expect, openDemo, openGuide, test } from './fixtures';
import { planImplant } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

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

const angle = (p: number[], q: number[]) => (Math.acos(Math.min(1, Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))) * 180) / Math.PI;

test('guide: passive model on the demo scan, offset, suggested path, from the view, live undercuts while dragging, undo, project', async ({ page }) => {
  test.setTimeout(300_000);
  await planImplant(page);
  const scanId = await page.evaluate(() => window.app.scans.find((s: { fileName: string }) => s.fileName === 'demo-lower-jaw.stl').id);

  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect(page.locator('#guide-step-title')).toContainText('Model and path of insertion');
  await expect(page.locator('#guide-base')).toHaveValue(`scan:${scanId}`);
  await expect(page.locator('#guide-offset')).toHaveValue('0.1');
  // the 3D view shows the model, not the CBCT's surface
  expect(await page.evaluate(() => window.app.cbct3dShown())).toBe(false);
  await expect(page.locator('#guide-show-cbct')).not.toBeChecked();

  // the passive model is made (in the worker) and shown, with the undercuts below the crowns' bulge
  await expect.poll(async () => (await passiveInfo(page)).passive, { timeout: 60_000 }).toBeGreaterThan(1000);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('#guide-status')).toContainText('Path of insertion suggested');
  await expect(page.locator('#guide-undercut-area')).toContainText('mm² of undercut blocked out');
  expect((await passiveInfo(page)).undercuts).toBeGreaterThan(100);
  const plan0 = await page.evaluate(() => window.app.guidePlan);
  expect(plan0.base).toEqual({ kind: 'scan', id: scanId });
  const occ = await page.evaluate(() => window.app.apicalDirection('lower'));
  expect(angle(plan0.path, occ)).toBeLessThan(26);
  await expect(page.locator('#guide-path-info')).toContainText('°');

  // the offset rebuilds it
  const v0 = (await passiveInfo(page)).version;
  await page.fill('#guide-offset', '0.3');
  await page.press('#guide-offset', 'Enter');
  await expect.poll(async () => (await passiveInfo(page)).version, { timeout: 60_000 }).toBeGreaterThan(v0);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  expect(await page.evaluate(() => window.app.guidePlan.offset)).toBe(0.3);

  // the path from the view: looking at the jaw from a little to the side
  await page.evaluate(() => {
    const a = window.app;
    const v = a.view3d as unknown as { setCamera(c: object): void; getCamera(): { target: number[] } };
    const n = (x: number[]) => {
      const l = Math.hypot(...x);
      return x.map((c) => c / l);
    };
    const fwd = n([0.25, 0, -1]), up = n([0, 1, 0]);
    const right = [fwd[1] * up[2] - fwd[2] * up[1], fwd[2] * up[0] - fwd[0] * up[2], fwd[0] * up[1] - fwd[1] * up[0]];
    v.setCamera({ fwd, up, right, target: v.getCamera().target });
    a.changed();
  });
  await page.click('#btn-guide-view');
  const fromView = await page.evaluate(() => window.app.guidePlan.path);
  expect(angle(fromView, [0.25 / Math.hypot(0.25, 1), 0, -1 / Math.hypot(0.25, 1)])).toBeLessThan(0.5);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  // and back to the occlusal direction
  await page.click('#btn-guide-occlusal');
  await expect.poll(async () => angle(await page.evaluate(() => window.app.guidePlan.path), occ)).toBeLessThan(0.01);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('front');
    a.changed();
  });
  await page.waitForTimeout(400);

  // the undercuts can be hidden
  await page.uncheck('#guide-show-undercuts');
  await expect.poll(() => page.evaluate(() => window.app.guideView.showUndercuts)).toBe(false);
  await page.check('#guide-show-undercuts');

  // drag the arrow's handle in 3D: the undercuts follow while the button is held, the path tilts
  const before = await page.evaluate(() => {
    const a = window.app;
    const gv = a.guideView;
    const path = a.guidePlan.path;
    const h = gv.anchor.map((c: number, k: number) => c - path[k] * 18);
    const s = (a.view3d as unknown as { projectPoint(w: number[]): number[] | null }).projectPoint(h);
    const r = a.view3d.el.getBoundingClientRect();
    return { path: [...path], x: r.x + s![0], y: r.y + s![1] };
  });
  const uc0 = await page.evaluate(() => window.app.guideView.undercuts);
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(before.x + i * 5, before.y, { steps: 1 });
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(400);
  // (still held) the shading is a new one, along the dragged path
  expect(await page.evaluate((u0) => window.app.guideView.undercuts !== null && JSON.stringify(window.app.guideView.undercuts.idx.length) !== JSON.stringify(u0?.idx.length), uc0)).toBe(true);
  await page.mouse.up();
  const after = await page.evaluate(() => [...window.app.guidePlan.path]);
  expect(angle(after, before.path)).toBeGreaterThan(2);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 60_000 });

  // undo brings the path back; redo the drag
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(async () => angle(await page.evaluate(() => window.app.guidePlan.path), before.path)).toBeLessThan(1e-4);
  await page.keyboard.press('Control+y');
  await expect.poll(async () => angle(await page.evaluate(() => window.app.guidePlan.path), after)).toBeLessThan(1e-4);

  // a scan is the first choice of base
  const options = await page.locator('#guide-base option').allTextContents();
  expect(options[0]).toContain('Scan: Lower jaw');

  // saved and reopened: the plan comes back and its passive model is made again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('guide.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const plan1 = await page.evaluate(() => window.app.guidePlan);
  expect(plan1.offset).toBe(0.3);
  expect(angle(plan1.path, after)).toBeLessThan(1e-4);
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect.poll(async () => (await passiveInfo(page)).passive, { timeout: 60_000 }).toBeGreaterThan(1000);

  // deleted (step 6), and back with Ctrl+Z
  await page.click('#guide-steps button[data-step="5"]');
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
  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  await expect(page.locator('#guide-start-note')).toContainText('align an intraoral scan');
  expect(await page.evaluate(() => window.app.guidePlan)).toBeNull();
});
