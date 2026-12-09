// Surgical guide, stage 6: a shell guide on a (made-up) aligned scan, chosen when the guide is
// started. A margin is suggested around the tubes, drawn by hand, edited in 3D (a point dragged,
// added on the line, removed with a right click); the shell's thickness; undo; the project.
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildStatus, guideVersion, plan, screenOf } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

const margin = (page: Page) => page.evaluate(() => window.app.guidePlan.margin as number[][]);
const settled = (page: Page) => expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 90_000 });

test('shell guide: chosen at the start, margin around the tubes, drawn and edited in 3D, thickness, undo, project', async ({ page }) => {
  test.setTimeout(300_000);
  await plan(page);
  await page.click('button[data-panel="guide"]');
  await expect(page.locator('#btn-guide-start-frame')).toBeVisible();
  await page.click('#btn-guide-start-shell');
  await expect.poll(() => page.evaluate(() => !!window.app.guideView.passive), { timeout: 60_000 }).toBe(true);
  expect(await page.evaluate(() => window.app.guidePlan.type)).toBe('shell');
  await expect(page.locator('#guide-shell-box')).toBeVisible();
  await expect(page.locator('#guide-frame-box')).toBeHidden();
  await expect(page.locator('#guide-type-shell')).toHaveClass(/active/);
  await expect(buildStatus(page)).toContainText('Draw the margin');

  // a margin around the tubes: the shell with both tubes in it, one piece
  await page.click('#btn-guide-margin-auto');
  await expect.poll(async () => (await margin(page)).length).toBeGreaterThan(20);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  await settled(page);
  await expect(page.locator('#guide-margin-info')).toContainText('Margin:');

  // drawn by hand instead: round the implant only – the pin's tube is then a piece of its own
  await page.click('#btn-guide-margin-clear');
  await expect(page.locator('#guide-margin-info')).toContainText('No margin');
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('top');
    a.changed();
  });
  await page.waitForTimeout(300);
  await page.click('#btn-guide-margin');
  await expect(page.locator('#guide-margin-hint')).toContainText('press Enter to close the margin');
  const corners = await page.evaluate(() => {
    const a = window.app;
    const imp = a.implants.find((i: { pin?: unknown }) => !i.pin);
    const F = a.frame;
    const top = imp.center.map((c: number, k: number) => c - (imp.axis[k] * imp.length) / 2 + F[2][k] * 2);
    return [0, 1, 2, 3, 4].map((k) => {
      const t = (2 * Math.PI * k) / 5;
      return top.map((c: number, j: number) => c + F[0][j] * 6 * Math.cos(t) + F[1][j] * 6 * Math.sin(t));
    });
  });
  for (const c of corners) {
    const s = await screenOf(page, c);
    await page.mouse.click(s.x, s.y);
  }
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await margin(page)).length).toBe(5);
  await expect(page.locator('#btn-guide-margin')).toHaveText('Edit margin');
  await expect(page.locator('#guide-margin-hint')).toContainText('Drag a point');
  await settled(page);
  await expect(buildStatus(page)).toContainText('2 separate pieces', { timeout: 120_000 });

  // a point dragged out (and the drag undone)
  const m0 = await margin(page);
  const p0 = await screenOf(page, m0[0]);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(p0.x + i * 4, p0.y + i * 2);
  await page.mouse.up();
  const m1 = await margin(page);
  expect(Math.hypot(m1[0][0] - m0[0][0], m1[0][1] - m0[0][1], m1[0][2] - m0[0][2])).toBeGreaterThan(0.5);
  expect(m1.slice(1)).toEqual(m0.slice(1));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => margin(page)).toEqual(m0);
  // a click on the line adds a point there; a right click on a point removes it
  const mid = m0[1].map((v, k) => (v + m0[2][k]) / 2);
  const sm = await screenOf(page, mid);
  await page.mouse.click(sm.x, sm.y);
  await expect.poll(async () => (await margin(page)).length).toBe(6);
  const p3 = await screenOf(page, (await margin(page))[3]);
  await page.mouse.click(p3.x, p3.y, { button: 'right' });
  await expect.poll(async () => (await margin(page)).length).toBe(5);
  await page.click('#btn-guide-margin');
  await expect(page.locator('#btn-guide-margin')).not.toHaveClass(/active/);

  // back to the margin round both tubes; a thicker shell
  await page.click('#btn-guide-margin-auto');
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  const v0 = await guideVersion(page);
  await page.fill('#guide-thickness', '2.5');
  await page.press('#guide-thickness', 'Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.thickness)).toBe(2.5);
  await expect.poll(() => guideVersion(page), { timeout: 90_000 }).toBeGreaterThan(v0);
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });

  // the type can be changed afterwards (and back)
  await page.click('#guide-type-frame');
  await expect(page.locator('#guide-frame-box')).toBeVisible();
  await expect(page.locator('#guide-shell-box')).toBeHidden();
  await page.click('#guide-type-shell');
  await expect(page.locator('#guide-shell-box')).toBeVisible();
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });

  // saved and reopened
  const n = (await margin(page)).length;
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('shell.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const p1 = await page.evaluate(() => window.app.guidePlan);
  expect(p1.type).toBe('shell');
  expect(p1.thickness).toBe(2.5);
  expect(p1.margin.length).toBe(n);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
});
