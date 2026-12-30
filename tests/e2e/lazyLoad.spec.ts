// Parts of the app load when first used (the waxup's editing and panel, scan alignment, the mesh
// editor, the dual scan, the library creator, the trackpad guide, the PDF report): not with the page; on first use they
// come in and work; when one cannot be fetched (offline) the status bar says so, and a later try
// loads it.
import { expect, openDemo, test } from './fixtures';

const ON_DEMAND = /\/assets\/(waxupEdit|waxupPanel|alignUi|meshEditor|meshViewer|dualScanUi|tutorial|report|jspdf|creator|meshWorker)[-.]/;

test('on-demand parts are not loaded with the page, and load when first used', async ({ page }) => {
  const fetched: string[] = [];
  page.on('request', (r) => fetched.push(new URL(r.url()).pathname));
  await openDemo(page);
  await page.keyboard.press('2');
  await page.waitForTimeout(500);
  expect(fetched.filter((p) => ON_DEMAND.test(p))).toEqual([]);

  // the Waxup panel brings its editing in: the 3D view gets its editor
  await page.click('[data-panel="waxup"]');
  await expect.poll(() => page.evaluate(() => !!window.app.view3d.waxEditor)).toBe(true);
  expect(fetched.some((p) => /\/assets\/waxupEdit-/.test(p))).toBe(true);
  expect(fetched.some((p) => /\/assets\/waxupPanel-/.test(p))).toBe(true);
  // … and its panel works (tabs switch)
  await page.click('[data-wtab="advanced"]');
  await expect(page.locator('#panel-waxup [data-page="advanced"]')).toBeVisible();
});

test('a part that cannot be fetched says so; the next try loads it', async ({ page }) => {
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await openDemo(page);
  // as if offline: the report's code cannot be fetched
  await page.route(/\/assets\/report-/, (r) => r.abort('internetdisconnected'));
  await page.click('#btn-export-menu');
  await page.click('#btn-export-report');
  await expect(page.locator('#status-msg')).toContainText('Could not load the PDF report');
  await expect(page.locator('#status-msg')).toContainText('Download everything for offline use');
  // back online: it loads and the report is made
  await page.unroute(/\/assets\/report-/);
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.click('#btn-export-menu');
  await page.click('#btn-export-report');
  expect((await download).suggestedFilename()).toMatch(/planning_report.*\.pdf$/);
});
