// The demo opens like a scan: in ② Plan (drawing the curve) when "Open scans directly in ② Plan" is
// on – the default – and in ① Reorient when it is off.
import { expect, openDemo, test } from './fixtures';

test('the demo follows "Open scans directly in Plan"', async ({ page }) => {
  await openDemo(page);
  expect(await page.evaluate(() => window.app.mode)).toBe('plan');
  await expect(page.locator('#layout-plan')).toHaveClass(/drawing-curve/);
  await expect(page.locator('#status-msg')).toContainText('draw the panoramic curve');

  // the setting off: ① Reorient
  await page.click('#btn-settings');
  await page.locator('#set-open-plan').uncheck();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.click('[data-act="demo"]');
  await page.waitForFunction(() => !!window.app.vol);
  expect(await page.evaluate(() => window.app.mode)).toBe('mpr');
});
