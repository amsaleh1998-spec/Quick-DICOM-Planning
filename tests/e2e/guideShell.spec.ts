// The shell guide on the demo's lower-jaw scan: chosen at the start; its margin suggested along the
// teeth on both sides of the implant, every point on the model; more teeth covered, then fewer; a
// point dragged, one added on the line, one removed; the thickness; one piece out of the passive
// model with its bore clear; undo; the project.
import { type Page } from '@playwright/test';
import { expect, openGuide, test } from './fixtures';
import { buildStatus, click3d, goStep, guideVersion, measureGuide, planImplant, screenOf, settled } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

/** How far the margin's points lie from the passive model along the path (mm), and a point on the model halfway along its longest stretch. */
const marginCheck = (page: Page) =>
  page.evaluate(() => {
    const a = window.app;
    const pm = a.guideDesigner.passive() as { frame: { U: number[]; V: number[]; W: number[] }; Hp: { u0: number; v0: number; h: number; nu: number; nv: number; H: Float32Array } };
    const { U, V, W } = pm.frame;
    const T = pm.Hp;
    const at = (u: number, v: number) => {
      const x = (u - T.u0) / T.h, y = (v - T.v0) / T.h;
      const i = Math.floor(x), j = Math.floor(y);
      if (i < 0 || j < 0 || i >= T.nu - 1 || j >= T.nv - 1) return -Infinity;
      const fx = x - i, fy = y - j;
      const c = [T.H[i + j * T.nu], T.H[i + 1 + j * T.nu], T.H[i + (j + 1) * T.nu], T.H[i + 1 + (j + 1) * T.nu]];
      if (c.some((q) => q === -Infinity)) return -Infinity;
      return c[0] * (1 - fx) * (1 - fy) + c[1] * fx * (1 - fy) + c[2] * (1 - fx) * fy + c[3] * fx * fy;
    };
    const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    const m: number[][] = a.guidePlan.margin;
    let off = 0;
    for (const p of m) off = Math.max(off, Math.abs(dot(p, W) - at(dot(p, U), dot(p, V))));
    // the middle of the longest stretch (clear of the points, which a click would drag)
    let j = 0;
    for (let i = 0; i < m.length; i++) {
      const L = (k: number) => Math.hypot(dot(m[k], U) - dot(m[(k + 1) % m.length], U), dot(m[k], V) - dot(m[(k + 1) % m.length], V));
      if (L(i) > L(j)) j = i;
    }
    const q = m[(j + 1) % m.length];
    const u = (dot(m[j], U) + dot(q, U)) / 2, v = (dot(m[j], V) + dot(q, V)) / 2, w = at(u, v);
    const mid = [0, 1, 2].map((k) => u * U[k] + v * V[k] + w * W[k]);
    return { n: m.length, off, mid };
  });

test('shell guide: suggested margin on the model, cover, edit points, thickness, one piece, undo, project', async ({ page }) => {
  test.setTimeout(400_000);
  await planImplant(page);
  await openGuide(page);
  await page.click('#btn-guide-start-shell');
  expect(await page.evaluate(() => window.app.guidePlan.type)).toBe('shell');
  await settled(page);

  // step 3 is the margin: suggested on both sides of the implant, every point on the model
  await goStep(page, 2);
  await expect(page.locator('#guide-steps button[data-step="2"]')).toContainText('Margin');
  await expect(page.locator('#guide-shell-supports')).toBeVisible();
  await expect(page.locator('#guide-frame-supports')).toBeHidden();
  const c0 = await marginCheck(page);
  expect(c0.n).toBeGreaterThanOrEqual(8);
  expect(c0.off).toBeLessThan(0.3);
  await expect(page.locator('#guide-margin-info')).toContainText(`Margin: ${c0.n} points on the model`);

  // the whole arch, then two teeth each side again: suggested again each time
  await page.selectOption('#guide-cover', 'all');
  await expect.poll(async () => (await marginCheck(page)).n, { timeout: 30_000 }).toBeGreaterThan(c0.n);
  expect((await marginCheck(page)).off).toBeLessThan(0.3);
  await page.selectOption('#guide-cover', '2');
  await expect.poll(async () => (await marginCheck(page)).n, { timeout: 30_000 }).toBe(c0.n);

  // edit: a point dragged stays on the model
  await page.click('#btn-guide-margin');
  await expect(page.locator('#btn-guide-margin')).toHaveClass(/active/);
  await expect(page.locator('#guide-tool-hint')).toContainText('Drag a point');
  await settled(page);
  const p3 = await page.evaluate(() => window.app.guidePlan.margin[3]);
  const s3 = await screenOf(page, p3);
  await page.mouse.move(s3.x, s3.y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(s3.x + i * 3, s3.y + i * 2, { steps: 1 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate((p) => Math.hypot(...window.app.guidePlan.margin[3].map((c: number, k: number) => c - p[k])), p3)).toBeGreaterThan(0.3);
  expect((await marginCheck(page)).off).toBeLessThan(0.3);
  expect((await marginCheck(page)).n).toBe(c0.n);
  // a click on the line adds a point there
  await click3d(page, (await marginCheck(page)).mid);
  await expect.poll(async () => (await marginCheck(page)).n).toBe(c0.n + 1);
  // a right click on a point removes it
  const p5 = await page.evaluate(() => window.app.guidePlan.margin[5]);
  await click3d(page, p5, { button: 'right' });
  await expect.poll(async () => (await marginCheck(page)).n).toBe(c0.n);
  // undone: the point is back
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await marginCheck(page)).n).toBe(c0.n + 1);
  await page.click('#btn-guide-margin');

  // step 4: the thickness is a setting; built in one piece, outside the passive model, bore clear
  await goStep(page, 3);
  await expect(page.locator('#guide-thickness')).toBeVisible();
  await settled(page);
  const v1 = await guideVersion(page);
  await page.fill('#guide-thickness', '2.5');
  await page.press('#guide-thickness', 'Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.thickness)).toBe(2.5);
  await expect.poll(() => guideVersion(page), { timeout: 120_000 }).toBeGreaterThan(v1);
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  const m = await measureGuide(page);
  expect(m!.components).toBe(1);
  expect(m!.entered).toBe(0);
  expect(m!.inBore).toBe(0);
  expect(m!.vertices).toBeLessThan(100_000);

  // saved and reopened
  const n1 = (await marginCheck(page)).n;
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('shell.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const p1 = await page.evaluate(() => window.app.guidePlan);
  expect(p1.type).toBe('shell');
  expect(p1.margin.length).toBe(n1);
  expect(p1.thickness).toBe(2.5);
  await expect(page.locator('#guide-body')).toBeVisible();
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
});
