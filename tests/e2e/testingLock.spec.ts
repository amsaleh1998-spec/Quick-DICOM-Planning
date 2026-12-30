// The Testing module (the surgical guide, aligning without teeth) is locked while it is under
// development: its panel shows a lock screen,
// a wrong password keeps it locked, 2255 opens it for the rest of the tab's life. While locked, the
// guide export and the calibration pieces are hidden and the designer is not loaded; a project with
// a saved guide still opens, and its guide is kept in the file untouched, neither shown nor built.
import { readFileSync } from 'node:fs';
import { type Page } from '@playwright/test';
import { expect, openDemo, test } from './fixtures';
import { readZip } from '../../src/zip';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
});

async function saveProject(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath(name);
  await dl.saveAs(file);
  const buf = readFileSync(file);
  const entries = await readZip(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  return { file, guide: JSON.parse(new TextDecoder().decode(entries.get('project.json')!)).state.guide };
}

/** The Testing panel shown (a rail button toggles its panel: not clicked when it is open already). */
async function showTestingPanel(page: Page) {
  if (!(await page.locator('#panel-testing').isVisible())) await page.click('button[data-panel="testing"]');
  await expect(page.locator('#panel-testing')).toBeVisible();
}

test('testing lock: lock screen, wrong and right password, nothing reachable while locked, saved guide kept', async ({ page, context }) => {
  test.setTimeout(120_000);
  await openDemo(page);
  await page.keyboard.press('2');

  // locked: the lock screen, nothing of the designer
  await page.click('button[data-panel="testing"]');
  await expect(page.locator('#testing-lock')).toBeVisible();
  await expect(page.locator('#testing-lock')).toContainText('This module is under development');
  await expect(page.locator('#guide-main')).toBeHidden();
  await expect(page.locator('#testing-main')).toBeHidden();
  await expect(page.locator('#btn-testing-guide')).toBeHidden();
  await expect(page.locator('#btn-testing-gingiva')).toBeHidden();
  await expect(page.locator('#gingiva-main')).toBeHidden();
  await expect(page.locator('#btn-guide-start-frame')).toBeHidden();
  await expect(page.locator('#btn-export-guide')).toBeHidden();
  await expect(page.locator('#btn-lib-calibration')).toBeHidden();
  await expect(page.locator('#btn-tube-calibration')).toBeHidden();
  expect(await page.evaluate(() => window.app.guideDesigner)).toBeNull();

  // a wrong password says so and stays locked
  await page.fill('#testing-lock-pw', '1234');
  await page.press('#testing-lock-pw', 'Enter');
  await expect(page.locator('#testing-lock-error')).toBeVisible();
  await expect(page.locator('#testing-lock-error')).toContainText('Wrong password');
  await expect(page.locator('#guide-main')).toBeHidden();
  expect(await page.evaluate(() => window.app.guideDesigner)).toBeNull();

  // a project holding a guide (made up here) is saved while locked: the guide is kept as it is
  await page.evaluate(() => {
    const a = window.app as unknown as { guidePlan: unknown; commitHistory(): void; changed(): void };
    a.guidePlan = {
      base: null, offset: 0.15, path: [0, 0.1, -0.995], h: 0.2, type: 'frame', members: null,
      contacts: [], areas: [], pad: { radius: 2.5, thickness: 1.5 }, bar: { radius: 1.2 }, margin: [], thickness: 2, strokes: [], bars: [],
      note: 'kept untouched',
    };
    a.commitHistory();
    a.changed();
  });
  const saved = await saveProject(page, 'locked.qdp');
  expect(saved.guide.note).toBe('kept untouched');

  // opened in a new tab (locked again): it opens, the guide is neither shown nor built, and saved again unchanged
  const tab = await context.newPage();
  await tab.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await tab.goto('./');
  await tab.setInputFiles('#project-input', saved.file);
  await tab.waitForFunction(() => !!window.app.guidePlan, null, { timeout: 60_000 });
  await tab.waitForTimeout(1500);
  const state = await tab.evaluate(() => ({ designer: !!window.app.guideDesigner, guide: !!window.app.guideView.guide, passive: !!window.app.guideView.passive }));
  expect(state).toEqual({ designer: false, guide: false, passive: false });
  await showTestingPanel(tab);
  await expect(tab.locator('#testing-lock')).toBeVisible();
  await expect(tab.locator('#guide-body')).toBeHidden();
  const again = await saveProject(tab, 'locked-again.qdp');
  expect(again.guide).toEqual(saved.guide);

  // the right password opens it: the tools inside; the designer loads with the project's guide
  await tab.fill('#testing-lock-pw', '2255');
  await tab.press('#testing-lock-pw', 'Enter');
  await expect(tab.locator('#testing-lock')).toBeHidden();
  await expect(tab.locator('#btn-testing-gingiva')).toBeVisible();
  await tab.click('#btn-testing-guide');
  await expect(tab.locator('#guide-main')).toBeVisible();
  await expect(tab.locator('#guide-body')).toBeVisible();
  await expect.poll(() => tab.evaluate(() => !!window.app.guideDesigner)).toBe(true);
  await expect(tab.locator('#btn-export-guide')).toBeAttached();
  expect(await tab.locator('#btn-export-guide').evaluate((e) => e.classList.contains('hidden'))).toBe(false);

  // it stays unlocked in this tab (a reload), the first tab is still locked
  await tab.reload();
  await tab.waitForFunction(() => !!window.app);
  await tab.click('[data-act="demo"]');
  await tab.waitForFunction(() => !!window.app.vol);
  await tab.keyboard.press('2');
  await showTestingPanel(tab);
  await expect(tab.locator('#testing-main')).toBeVisible();
  await expect(tab.locator('#testing-lock')).toBeHidden();
  await expect(page.locator('#testing-lock')).toBeVisible();
  await expect(page.locator('#testing-main')).toBeHidden();
});
