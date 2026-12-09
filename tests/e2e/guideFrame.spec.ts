// Surgical guide, stage 5: a frame guide on a (made-up) aligned scan. Tubes and a pin's tube are in
// it; contact points are clicked on the teeth in 3D and a soft-tissue area is drawn; bars join them
// over the passive model; the guide is one piece, built again after every change, undone, saved.
import { expect, test } from './fixtures';
import { buildStatus, crownTops, guideVersion, plan, screenOf } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

test('frame guide: tubes, contact points and an area in 3D, bars, one piece, undo, project', async ({ page }) => {
  test.setTimeout(300_000);
  await plan(page);
  await page.click('button[data-panel="guide"]');
  await page.click('#btn-guide-start-frame');
  await expect.poll(() => page.evaluate(() => !!window.app.guideView.passive), { timeout: 60_000 }).toBe(true);
  await expect(page.locator('#guide-frame-box')).toBeVisible();
  expect(await page.evaluate(() => window.app.guidePlan.type)).toBe('frame');
  // both tubes are in it
  await expect(page.locator('#guide-members input[type=checkbox]')).toHaveCount(2);
  await expect(page.locator('#guide-members input:checked')).toHaveCount(2);
  // with the tubes alone, it is built already – two tubes, nothing to join them but a bar
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 90_000 });

  // contact points on two crowns, clicked in 3D (looking from above)
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('top');
    a.changed();
  });
  await page.waitForTimeout(300);
  await page.click('#btn-guide-contacts');
  await expect(page.locator('#btn-guide-contacts')).toHaveClass(/active/);
  await expect(page.locator('#guide-tool-hint')).toContainText('Click the teeth');
  const tops = await crownTops(page);
  const v0 = await guideVersion(page);
  for (const t of tops.slice(0, 2)) {
    const s = await screenOf(page, t);
    await page.mouse.click(s.x, s.y);
  }
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.contacts.length)).toBe(2);
  await expect(page.locator('#guide-rest-info')).toContainText('2 contact points');
  await expect.poll(() => guideVersion(page), { timeout: 90_000 }).toBeGreaterThan(v0);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 90_000 });
  await expect(buildStatus(page)).toContainText('one piece');
  // a drag still turns the view (and adds nothing)
  const s0 = await screenOf(page, tops[2]);
  await page.mouse.move(s0.x, s0.y);
  await page.mouse.down();
  await page.mouse.move(s0.x + 30, s0.y + 10, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.app.guidePlan.contacts.length)).toBe(2);
  // a click on a pad removes it; Ctrl+Z puts it back
  await page.evaluate(() => {
    const a = window.app;
    a.view3d.setPreset('top');
    a.changed();
  });
  await page.waitForTimeout(300);
  const s1 = await screenOf(page, tops[1]);
  await page.mouse.click(s1.x, s1.y);
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.contacts.length)).toBe(1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.contacts.length)).toBe(2);
  await page.click('#btn-guide-contacts');
  await expect(page.locator('#btn-guide-contacts')).not.toHaveClass(/active/);

  // a soft-tissue area: four corners on the gum around the pin, closed with Enter
  await page.click('#btn-guide-area');
  const corners = await page.evaluate(() => {
    const a = window.app;
    const pin = a.implants.find((i: { pin?: unknown }) => i.pin);
    const F = a.frame;
    const top = pin.center.map((c: number, k: number) => c - (pin.axis[k] * pin.length) / 2 + F[2][k] * 2);
    return [
      [-3, -2],
      [3, -2],
      [3, 2],
      [-3, 2],
    ].map(([x, y]) => top.map((c: number, k: number) => c + F[0][k] * x + F[1][k] * y));
  });
  for (const c of corners) {
    const s = await screenOf(page, c);
    await page.mouse.click(s.x, s.y);
  }
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.areas.length)).toBe(1);
  expect(await page.evaluate(() => window.app.guidePlan.areas[0].length)).toBe(4);
  await expect(page.locator('#guide-areas li')).toHaveCount(1);
  await page.click('#btn-guide-area');
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 90_000 });
  await expect(buildStatus(page)).toContainText('one piece');

  // sizes are settings: a thicker bar builds it again
  const v1 = await guideVersion(page);
  await page.fill('#guide-bar-d', '3');
  await page.press('#guide-bar-d', 'Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.bar.radius)).toBe(1.5);
  await expect.poll(() => guideVersion(page), { timeout: 90_000 }).toBeGreaterThan(v1);

  // the pin's tube taken out of the guide, then back
  await page.locator('#guide-members input').nth(1).uncheck();
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.members.length)).toBe(1);
  await page.locator('#guide-members input').nth(1).check();
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.members.length)).toBe(2);
  await expect(page.locator('#guide-progress-row')).toBeHidden({ timeout: 90_000 });
  await expect(buildStatus(page)).toContainText('one piece');

  // listed under Objects, hidden and shown
  await expect(page.locator('#objects li', { hasText: 'Passive model' })).toBeVisible();
  const eye = page.locator('#objects button[data-k="guidemesh"]');
  await expect(eye).toBeVisible();
  await eye.click();
  expect(await page.evaluate(() => window.app.guideView.showGuide)).toBe(false);
  await expect(page.locator('#guide-show-guide')).not.toBeChecked();
  await page.locator('#objects button[data-k="guidemesh"]').click();
  expect(await page.evaluate(() => window.app.guideView.showGuide)).toBe(true);

  // saved and reopened: the design comes back and the guide is built again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('frame.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const p1 = await page.evaluate(() => window.app.guidePlan);
  expect(p1.contacts.length).toBe(2);
  expect(p1.areas.length).toBe(1);
  expect(p1.bar.radius).toBe(1.5);
  await expect(page.locator('#guide-body')).toBeVisible();
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
});
