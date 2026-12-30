// The demo's lower-jaw scan, and the guide workspace: with the guide designer open on a guide, the 3D
// view shows the model the guide sits on (the CBCT surface, the other scans and the waxup hidden,
// each with a switch). And "Bone surface (3D)" hides the CBCT surface also when there are no segments.
import { type Page } from '@playwright/test';
import { addDemoScan, expect, openDemo, openGuide, test } from './fixtures';

/** The 3D view's picture (PNG bytes): a picture with the bone surface in it compresses far less than an empty one. */
const shot3d = async (page: Page) => {
  const r = await page.evaluate(() => {
    const b = window.app.view3d.el.getBoundingClientRect();
    return { x: b.x + 4, y: b.y + 30, width: b.width - 8, height: b.height - 90 };
  });
  return (await page.screenshot({ clip: r })).length;
};

/** A volume surface where the front of the mandible is on screen (CPU ray cast, the shader's rules). */
const surfaceAtMiddle = (page: Page) =>
  page.evaluate(() => {
    const v = window.app.view3d as unknown as { projectPoint(w: number[]): number[] | null; pickSurface(p: number[]): number[] | null };
    // the front of the phantom's mandible (its body, under the incisors)
    const s = v.projectPoint([52.5, 18, 28]);
    return !!s && !!v.pickSurface(s);
  });

test('bone surface (3D) hides and shows the CBCT surface without segments', async ({ page }) => {
  await openDemo(page);
  await page.waitForTimeout(800);
  expect(await surfaceAtMiddle(page)).toBe(true);
  const shown = await shot3d(page);
  await page.click('#obj-groups [data-k="bone"]');
  expect(await page.evaluate(() => window.app.showUnsegmented)).toBe(false);
  await page.waitForTimeout(800);
  expect(await surfaceAtMiddle(page)).toBe(false);
  const hidden = await shot3d(page);
  expect(hidden).toBeLessThan(shown * 0.5);
  await page.click('#obj-groups [data-k="bone"]');
  await page.waitForTimeout(800);
  expect(await surfaceAtMiddle(page)).toBe(true);
});

test('guide workspace: the demo scan; CBCT surface, other scans and waxup hidden, each with a switch', async ({ page }) => {
  test.setTimeout(120_000);
  await openDemo(page);
  await page.keyboard.press('2');
  const scanId = await addDemoScan(page);
  const scan = await page.evaluate((id) => {
    const s = window.app.scans.find((x: { id: number }) => x.id === id);
    return { name: s.name, kind: s.kind, triangles: s.mesh.idx.length / 3, placed: !!s.transform };
  }, scanId);
  expect(scan).toEqual({ name: 'Lower jaw (demo)', kind: 'lower', triangles: scan.triangles, placed: true });
  expect(scan.triangles).toBeGreaterThan(150_000);
  // (added once)
  await expect(page.locator('#btn-demo-scan')).toBeDisabled();
  // another scan (an opposing jaw, made up)
  const otherId = await page.evaluate(() => {
    const a = window.app;
    const id = 990;
    a.scans.push({ id, name: 'Upper jaw (made up)', kind: 'upper', fileName: 'upper.stl', mesh: { pos: new Float32Array([40, 40, 50, 60, 40, 50, 50, 60, 50]), idx: new Uint32Array([0, 1, 2]), col: null }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], placement: { method: 'original' }, color: [200, 200, 200], vertexColors: false, opacity: 1, visible: true });
    a.changed();
    return id;
  });

  // outside the workspace everything shows
  expect(await page.evaluate(() => window.app.guideWorkspace)).toBe(false);
  expect(await surfaceAtMiddle(page)).toBe(true);

  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  await expect.poll(() => page.evaluate(() => window.app.guideWorkspace)).toBe(true);
  const state = () =>
    page.evaluate(
      ([a, b]) => {
        const app = window.app;
        const s = (id: number) => app.shownIn3d(app.scans.find((x: { id: number }) => x.id === id));
        return { cbct: app.cbct3dShown(), base: s(a), other: s(b), waxup: app.shownIn3d('waxup') };
      },
      [scanId, otherId],
    );
  expect(await state()).toEqual({ cbct: false, base: true, other: false, waxup: false });
  await page.waitForTimeout(800);
  expect(await surfaceAtMiddle(page)).toBe(false);
  // the Objects list shows them hidden; the panel's switches show them
  await expect(page.locator('#obj-groups [data-k="bone"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator(`#obj-groups [data-k="scan${otherId}"]`)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator(`#obj-groups [data-k="scan${scanId}"]`)).toHaveAttribute('aria-pressed', 'true');
  // the CBCT's threshold bar goes with its surface
  await expect(page.locator('#v3d-thr')).toBeHidden();
  // Model hides the scan and what is drawn on it (the passive model, once made)
  await expect.poll(() => page.evaluate(() => !!window.app.guideView.passive), { timeout: 60_000 }).toBe(true);
  await page.uncheck('#guide-show-model');
  expect((await state()).base).toBe(false);
  await page.check('#guide-show-model');
  expect((await state()).base).toBe(true);
  await page.check('#guide-show-cbct');
  expect((await state()).cbct).toBe(true);
  await expect(page.locator('#v3d-thr')).toBeVisible();
  await page.waitForTimeout(800);
  expect(await surfaceAtMiddle(page)).toBe(true);
  await page.uncheck('#guide-show-cbct');
  await page.check('#guide-show-others');
  expect(await state()).toEqual({ cbct: false, base: true, other: true, waxup: true });
  await page.uncheck('#guide-show-others');
  // an eye in Objects switches its kind on in the workspace
  await page.click('#obj-groups [data-k="bone"]');
  expect((await state()).cbct).toBe(true);
  await expect(page.locator('#guide-show-cbct')).toBeChecked();

  // leaving the guide designer leaves the workspace: everything shows again
  await page.click('button[data-panel="implants"]');
  await expect.poll(() => page.evaluate(() => window.app.guideWorkspace)).toBe(false);
  expect(await state()).toEqual({ cbct: true, base: true, other: true, waxup: true });
});
