// The frame guide on the demo's lower-jaw scan, step by step: an implant in the gap and a pin, each
// with a tube; contact surfaces suggested on the neighbouring teeth, a tooth clicked off and on, a
// contact surface painted; bars along the arch that brace every housing; a bar added by hand across
// the arch; one piece out of the passive model with its bores clear; undo; the project.
import { expect, openGuide, test } from './fixtures';
import { JAW, buildStatus, click3d, goStep, guideVersion, measureGuide, plan, screenOf, settled } from './guideHelpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

test('frame guide: steps, tooth contact surfaces, paint, braced bars along the arch, a cross-arch bar, undo, project', async ({ page }) => {
  test.setTimeout(400_000);
  await plan(page);
  await openGuide(page);
  await page.click('#btn-guide-start-frame');
  expect(await page.evaluate(() => window.app.guidePlan.type)).toBe('frame');
  // one step at a time
  await expect(page.locator('#guide-steps button')).toHaveCount(6);
  await expect(page.locator('.guide-step.on')).toHaveCount(1);
  await expect(page.locator('#guide-step-count')).toHaveText('Step 1 of 6');
  await expect(page.locator('#btn-guide-back')).toBeDisabled();
  await settled(page);

  // step 2: both tubes are in it
  await page.click('#btn-guide-next');
  await expect(page.locator('#guide-step-count')).toHaveText('Step 2 of 6');
  await expect(page.locator('#guide-members input[type=checkbox]')).toHaveCount(2);
  await expect(page.locator('#guide-members input:checked')).toHaveCount(2);
  await expect(page.locator('#guide-tube-notes')).toBeEmpty();

  // step 3: the teeth next to the tubes were suggested; a tooth clicked off and on again
  await page.click('#btn-guide-next');
  await expect(page.locator('#guide-frame-supports')).toBeVisible();
  await expect(page.locator('#guide-shell-supports')).toBeHidden();
  const n0 = await page.evaluate(() => window.app.guidePlan.teeth.length);
  expect(n0).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#guide-contact-info')).toContainText(`${n0} tooth contact surface`);
  await page.click('#btn-guide-teeth');
  await expect(page.locator('#btn-guide-teeth')).toHaveClass(/active/);
  await expect(page.locator('#guide-tool-hint')).toContainText('Click a tooth');
  // the molar distal of the gap is one of them
  const hasMolar = () => page.evaluate((m) => window.app.guidePlan.teeth.some((t: { p: number[] }) => Math.hypot(t.p[0] - m[0], t.p[1] - m[1]) < 4), JAW.tooth[126]);
  expect(await hasMolar()).toBe(true);
  await settled(page);
  await click3d(page, JAW.tooth[126]);
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.teeth.length)).toBe(n0 - 1);
  expect(await hasMolar()).toBe(false);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.teeth.length)).toBe(n0);
  // one more tooth, further mesial
  await click3d(page, JAW.tooth[91]);
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.teeth.length)).toBe(n0 + 1);
  // the contact surface is shown on the model
  await expect.poll(() => page.evaluate(() => (window.app.guideView.contact ? window.app.guideView.contact.idx.length : 0)), { timeout: 60_000 }).toBeGreaterThan(100);

  // a contact surface painted on the gum lingual of the gap
  await page.click('#btn-guide-paint');
  await expect(page.locator('#btn-guide-paint')).toHaveClass(/active/);
  const a = await screenOf(page, [JAW.gap[0] - 4, JAW.gap[1] - 1, JAW.gap[2] + 1]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(a.x + i * 3, a.y + i, { steps: 1 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.paint.length)).toBe(1);
  expect(await page.evaluate(() => window.app.guidePlan.paint[0].pts.length)).toBeGreaterThan(2);
  await expect(page.locator('#guide-contact-info')).toContainText('1 painted stroke');
  await page.click('#btn-guide-paint');

  // step 4: built, one piece; the bars run along the arch in order and every housing is braced
  await page.click('#btn-guide-next');
  await expect(page.locator('#guide-step-count')).toHaveText('Step 4 of 6');
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  await expect(page.locator('#guide-design-notes')).toContainText('bars along the arch join');
  await expect(page.locator('#guide-design-notes .error-text')).toHaveCount(0);
  const m1 = await measureGuide(page);
  expect(m1).not.toBeNull();
  expect(m1!.components).toBe(1);
  expect(m1!.entered).toBe(0);
  expect(m1!.inBore).toBe(0);
  // a slicer handles it: well under the limit
  expect(m1!.vertices).toBeLessThan(100_000);

  // bar sizes are settings
  const v1 = await guideVersion(page);
  await page.fill('#guide-bar-w', '5');
  await page.press('#guide-bar-w', 'Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.bar.width)).toBe(5);
  await expect.poll(() => guideVersion(page), { timeout: 120_000 }).toBeGreaterThan(v1);

  // a cross-arch bar by hand: from the housing's side to a molar on the other side, Enter finishes
  await page.click('#btn-guide-crossbar');
  await expect(page.locator('#guide-build-hint')).toContainText('Click points on the model');
  await click3d(page, JAW.tooth[106]);
  await click3d(page, JAW.tooth[28]);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.crossBars.length)).toBe(1);
  await expect(page.locator('#guide-crossbars li')).toHaveCount(1);
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
  // undone and done again
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.crossBars.length)).toBe(0);
  await page.keyboard.press('Control+y');
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.crossBars.length)).toBe(1);

  // the pin's tube taken out of the guide, then back
  await goStep(page, 1);
  await page.locator('#guide-members input').nth(1).uncheck();
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.members.length)).toBe(1);
  await page.locator('#guide-members input').nth(1).check();
  await expect.poll(() => page.evaluate(() => window.app.guidePlan.members.length)).toBe(2);

  // listed under Objects, hidden and shown
  await expect(page.locator('#objects li', { hasText: 'Passive model' })).toBeVisible();
  await page.locator('#objects button[data-k="guidemesh"]').click();
  expect(await page.evaluate(() => window.app.guideView.showGuide)).toBe(false);
  await expect(page.locator('#guide-show-guide')).not.toBeChecked();
  await page.locator('#objects button[data-k="guidemesh"]').click();
  expect(await page.evaluate(() => window.app.guideView.showGuide)).toBe(true);
  await goStep(page, 3);
  await settled(page);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });

  // saved and reopened: the design comes back and the guide is built again
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('frame.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  const p1 = await page.evaluate(() => window.app.guidePlan);
  expect(p1.teeth.length).toBe(n0 + 1);
  expect(p1.paint.length).toBe(1);
  expect(p1.crossBars.length).toBe(1);
  expect(p1.bar.width).toBe(5);
  await expect(page.locator('#guide-body')).toBeVisible();
  await goStep(page, 3);
  await expect(buildStatus(page)).toContainText('one piece', { timeout: 120_000 });
});
