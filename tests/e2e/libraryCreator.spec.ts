// The implant library creator: a library made from STL files (one of them not in the library frame)
// with one abutment, saved, used in the app at once, an implant of it placed with the library
// abutment, and the project saved and reopened; the saved file opens in the creator again.
import { type Page } from '@playwright/test';
import { clickView, expect, implantStlFolder, openDemo, test } from './fixtures';

test.beforeEach(async ({ page }) => {
  // no save dialog: files are downloads
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function openCreator(page: Page) {
  if (!(await page.locator('#panel-plan').isVisible())) await page.click('[data-panel="implants"]');
  if (!(await page.locator('#lib-box').evaluate((d: HTMLDetailsElement) => d.open))) await page.locator('#lib-box > summary').click();
  await page.click('#btn-lib-create');
  await expect(page.locator('.lib-creator')).toBeVisible();
}

const field = (page: Page, k: string) => page.locator(`.lc-fields [data-f="${k}"]`);

test('library creator: STL files and an abutment, saved, used at once, planned, project saved and reopened', async ({ page }) => {
  test.setTimeout(240_000);
  await openDemo(page);
  await openCreator(page);
  await expect(page.locator('.lc-notice')).toContainText('your own responsibility');
  await expect(page.locator('.lc-notice')).toContainText('Demonstration and education only');

  // a folder laid out by range / Implants|Abutments / system
  await page.setInputFiles('#lc-folder-input', implantStlFolder());
  await expect(page.locator('.lc-row.lc-z')).toHaveCount(4, { timeout: 60_000 });
  await expect(page.locator('.lc-row.lc-a')).toHaveCount(1);
  await expect(page.locator('.lc-row.lc-r .lc-name')).toHaveText(['Testco']);
  await expect(page.locator('.lc-row.lc-s .lc-name')).toHaveText(['Creator CX']);
  await expect(page.locator('.lc-row.lc-z .lc-name')).toHaveText(['4 × 10 mm', '4 × 12 mm', '4.5 × 10 mm', '5 × 12 mm']);

  // the file on its side: flagged, its axis detected – measured as the nominal size
  const side = page.locator('.lc-row.lc-z', { hasText: '4 × 12 mm' });
  await expect(side.locator('.lc-flag')).toHaveCount(1);
  await side.click();
  await expect(field(page, 'axis')).toHaveValue('auto');
  await expect(page.locator('.lc-measure')).toContainText('Length, platform → apex12 mm');
  await expect(page.locator('.lc-fields .lc-warn')).toContainText('Not in the library frame');
  // a wrong correction shows in the measures, and is undone by setting it back
  await field(page, 'platform').fill('-2');
  await field(page, 'platform').press('Enter');
  await expect(page.locator('.lc-measure')).toContainText('Connection above the platform2 mm');
  await expect(page.locator('.lc-fields')).toContainText('differs from the nominal');
  await field(page, 'platform').fill('0');
  await field(page, 'platform').press('Enter');
  await expect(page.locator('.lc-measure')).toContainText('Length, platform → apex12 mm');
  // flipped, the other end is the platform: still 12 mm, and the preview turns it over
  await field(page, 'flip').check();
  await expect(page.locator('.lc-measure')).toContainText('Length, platform → apex12 mm');
  await field(page, 'flip').uncheck();
  // a file in the frame is not flagged
  await page.locator('.lc-row.lc-z', { hasText: '4.5 × 10 mm' }).click();
  await expect(field(page, 'axis')).toHaveValue('file');
  await expect(page.locator('.lc-fields .lc-warn')).toHaveCount(0);

  // the abutment: name, angulation and gingival height from its file name, its axis derived
  await page.locator('.lc-row.lc-a').click();
  await expect(field(page, 'name')).toHaveValue('Angled 17 deg GH3');
  await expect(field(page, 'angle')).toHaveValue('17');
  await expect(field(page, 'gingiva')).toHaveValue('3');
  expect(Number(await field(page, 'tilt').inputValue())).toBeCloseTo(17, 0);
  // it fits two of the sizes
  await field(page, 'fits-some').check();
  for (const l of ['4 × 10 mm', '4 × 12 mm']) await page.locator('.lc-fits label', { hasText: l }).locator('input').uncheck();
  await expect(field(page, 'ref').locator('option')).toHaveText(['4.5 × 10 mm', '5 × 12 mm']);
  await expect(page.locator('.lc-legend')).toContainText('on 4.5 × 10 mm');

  // unsaved: closing asks
  await page.click('.lib-creator .modal-close');
  await expect(page.locator('.app-ask')).toContainText('not saved');
  await page.click('.app-ask .ask-cancel');
  await expect(page.locator('.lib-creator')).toBeVisible();

  // saved as version 1, then used at once
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('.lib-creator [data-a="save"]')]);
  expect(dl.suggestedFilename()).toBe('implant-library-v1.qdplib');
  const libFile = test.info().outputPath('creator.qdplib');
  await dl.saveAs(libFile);
  await expect(page.locator('.app-ask')).toContainText('Use this library now?');
  await page.click('.app-ask .ask-ok');
  await expect(page.locator('#lib-status')).toContainText('Version 1 · imported');
  await page.click('.lib-creator .modal-close'); // saved: closes without asking
  await expect(page.locator('.lib-creator')).toHaveCount(0);

  // planned: the creator's implant with its abutment
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('#btn-add-lower');
  await clickView(page, 'pano', 0.4, 0.55);
  await expect.poll(() => page.evaluate(() => window.app.implants.length)).toBe(1);
  await page.selectOption('#imp-brand', 'Testco');
  await page.selectOption('#imp-system', 'Creator CX');
  await page.selectOption('#imp-size', '4.5 × 10 mm');
  const imp = () => page.evaluate(() => window.app.implants[0]);
  expect((await imp()).lib.id).toBe('Testco / Creator CX / 4.5 × 10 mm');
  expect((await imp()).length).toBeCloseTo(10, 1);
  await page.locator('summary', { hasText: 'Abutment and prosthetic axis' }).click();
  await expect.poll(() => page.locator('#ab-type option').allTextContents()).toEqual(['None', 'Straight MUA 0°', 'Angled MUA 17°', 'Angled MUA 30°', 'Angled 17 deg GH3']);
  await page.selectOption('#ab-type', { label: 'Angled 17 deg GH3' });
  expect((await imp()).abutment).toMatchObject({ angle: 17, gingivalHeight: 3, lib: { id: 'Testco / Creator CX / abutment: Angled 17 deg GH3' } });
  await expect.poll(() => page.evaluate(() => !!window.app.abutmentMesh(window.app.implants[0]))).toBe(true);
  // a size it does not fit offers only the generic MUAs
  await page.selectOption('#imp-size', '4 × 10 mm');
  await expect.poll(() => page.locator('#ab-type option').allTextContents()).toEqual(['None', 'Straight MUA 0°', 'Angled MUA 17°', 'Angled MUA 30°']);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await imp()).abutment?.lib?.name).toBe('Angled 17 deg GH3');

  // the project, saved and reopened
  const [pdl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const project = test.info().outputPath('creator.qdp');
  await pdl.saveAs(project);
  await page.goto('./');
  await page.setInputFiles('#project-input', project);
  await page.waitForFunction(() => window.app.implants.length === 1, null, { timeout: 60_000 });
  expect((await imp()).lib.id).toBe('Testco / Creator CX / 4.5 × 10 mm');
  expect((await imp()).abutment.lib.name).toBe('Angled 17 deg GH3');
  await expect.poll(() => page.evaluate(() => !!window.app.abutmentMesh(window.app.implants[0]))).toBe(true);

  // the saved file opens in the creator again, as it was saved; the imported library too
  await openCreator(page);
  await page.setInputFiles('#lc-lib-input', libFile);
  await expect(page.locator('.lc-row.lc-z .lc-name')).toHaveText(['4 × 10 mm', '4 × 12 mm', '4.5 × 10 mm', '5 × 12 mm']);
  await page.locator('.lc-row.lc-a').click();
  await expect(page.locator('.lc-fits input:checked')).toHaveCount(2);
  await page.click('.lib-creator [data-a="installed"]');
  await expect(page.locator('#lc-title')).toContainText('the imported library (version 1)');
  await expect(page.locator('.lc-row.lc-a')).toHaveCount(1);
});

// (test titles in ASCII: their output folder holds the files the test uploads, and the test browser
// does not upload files from paths with other characters)
test('library creator: merging a library with the same sizes asks, apply to all answers the rest', async ({ page }) => {
  test.setTimeout(180_000);
  await openDemo(page);
  await openCreator(page);
  await page.setInputFiles('#lc-folder-input', implantStlFolder());
  await expect(page.locator('.lc-row.lc-z')).toHaveCount(4, { timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('.lib-creator [data-a="save"]')]);
  const libFile = test.info().outputPath('merge.qdplib');
  await dl.saveAs(libFile);
  await page.click('.app-ask .ask-cancel'); // not used now
  // merged into itself: the first duplicate asks; "keep both" for all
  await page.setInputFiles('#lc-merge-input', libFile);
  await expect(page.locator('.app-choose')).toContainText('both libraries hold the implant 4 × 10 mm');
  await page.locator('.app-choose .choose-all input').check();
  await page.locator('.app-choose button', { hasText: 'Keep both' }).click();
  await expect(page.locator('.lc-row.lc-z')).toHaveCount(8);
  await expect(page.locator('.lc-row.lc-a')).toHaveCount(2);
  await expect(page.locator('.lc-row.lc-z .lc-name').filter({ hasText: '(2)' })).toHaveCount(4);
  await expect(page.locator('.lc-progress')).toContainText('5 added, 0 replaced');
});
