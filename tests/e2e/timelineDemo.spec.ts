// The demo's made-up follow-ups: added from the Timeline panel, left alone by the planning report
// (which shows the CBCT the plan is made on), and there on a phone too.
import { clickView, expect, openDemo, test } from './fixtures';

test('the demo follow-ups, the report and the phone page', async ({ page }) => {
  test.setTimeout(170_000);
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await openDemo(page);
  await page.click('#rail [data-panel="timeline"]');
  await page.click('#btn-tl-demo');
  for (const button of ['Add and go on', 'Add to the timeline']) {
    await page.click('.fu-jaws [data-how="lower"]', { timeout: 30_000 });
    await expect(page.locator('#fu-result')).toContainText('Mandible on mandible', { timeout: 60_000 });
    await expect(page.locator('#fu-keep')).toHaveText(button);
    await page.click('#fu-keep');
  }
  await expect(page.locator('.tl-chip')).toHaveCount(3);
  await expect(page.locator('.tl-chip.on')).toContainText('T2');
  await expect(page.locator('#tl-demo')).toBeHidden();

  // the report: only the open CBCT is drawn while it is made, then T2 is back
  await page.keyboard.press('2');
  await page.evaluate(() => {
    const a = window.app;
    a.setCurve([-28, -14, 0, 14, 28].map((t) => [t, 20 + 0.064 * t * t - a.O[1]]));
    a.drawing = null;
    a.changed();
  });
  await page.keyboard.press('Escape');
  await page.click('#rail [data-panel="implants"]');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.evaluate(() => {
    const a = window.app;
    const w = window as unknown as { seen: number[] };
    w.seen = [];
    const image = a.times.image.bind(a.times);
    a.times.image = () => (document.querySelector('#loading:not(.hidden)') && w.seen.push(a.times.shownId), image());
  });
  await page.click('#btn-export-menu');
  await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.click('#btn-export-report')]);
  await expect(page.locator('.tl-chip.on')).toContainText('T2');
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.filter((id) => id === 0).length).toBeGreaterThan(5);

  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('demo-timeline.qdp');
  await dl.saveAs(file);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('./mobile.html?ui=mobile');
  await page.setInputFiles('#m-project-input', file);
  await expect(page.locator('.tl-chip')).toHaveCount(3, { timeout: 60_000 });
  await page.click('.tl-chip:has-text("T1")');
  await expect(page.locator('.tl-chip.on')).toContainText('T1');
  // the bar is above the views, not over them
  const bar = (await page.locator('.timeline-bar').boundingBox())!;
  const view = (await page.locator('.m-layout:not(.hidden)').boundingBox())!;
  expect(view.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
});
