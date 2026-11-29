// Before a scan is open, what cannot work yet is not offered: Save, Export, the ruler and the
// Reorient tools are disabled, window / level and the Objects list are not shown. Opening a scan
// brings them all.
import { expect, openDemo, test } from './fixtures';

test('with no scan open, only what can work is offered', async ({ page }) => {
  await page.goto('./');
  for (const id of ['btn-save-project', 'btn-export-menu', 'btn-ruler', 'btn-clear-measure', 'btn-straighten', 'btn-reset-rot', 'btn-reset-crop', 'btn-apply'])
    await expect(page.locator(`#${id}`), id).toBeDisabled();
  await expect(page.locator('#mpr-tools button').first()).toBeDisabled();
  await expect(page.locator('#toolbar .group.wl')).toBeHidden();
  await expect(page.locator('#objects')).toBeHidden();
  await expect(page.locator('#status-hint')).toContainText('Start: open a CBCT');
  // still there: opening, settings, help
  for (const id of ['btn-open-menu', 'btn-settings', 'btn-help']) await expect(page.locator(`#${id}`), id).toBeEnabled();

  await openDemo(page);
  for (const id of ['btn-save-project', 'btn-export-menu', 'btn-ruler']) await expect(page.locator(`#${id}`), id).toBeEnabled();
  await expect(page.locator('#toolbar .group.wl')).toBeVisible();
  await expect(page.locator('#objects')).toBeVisible();
  await expect(page.locator('#ww')).not.toHaveValue('1');
  await expect(page.locator('#status-hint')).toContainText('Curve:');
});
