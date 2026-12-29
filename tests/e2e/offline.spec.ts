// Settings → Download everything for offline use: every part that otherwise loads when first used
// is kept, so with the network cut the waxup and the PDF report still load; a new version deployed
// afterwards shows the copy as out of date. (The service worker serves the kept files: allowed here.)
import { expect, test } from './fixtures';

test.use({ serviceWorkers: 'allow' });

test('after the download for offline use, on-demand parts work with the network cut', async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await page.goto('./');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  // the size is shown before starting; the AI models are a separate choice, not ticked
  await page.click('#btn-settings');
  const btn = page.locator('#btn-offline');
  await expect(btn).toHaveText(/^Download everything for offline use \(\d+ MB\)$/);
  await expect(page.locator('#offline-model-label')).toContainText(/AI segmentation models \(\d+ MB\)/);
  await expect(page.locator('#offline-model')).not.toBeChecked();
  await btn.click();
  await expect(page.locator('#offline-status')).toContainText('Available offline – version', { timeout: 120_000 });
  // (the AI models were not downloaded)
  expect(await page.evaluate(async () => (await caches.keys()).some((k) => /^qdp-ai-(dental|total)segmentator/.test(k)))).toBe(false);

  // the network cut: the demo, the waxup's editing and the PDF report load from the kept copy
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => !!window.app);
  await page.click('[data-act="demo"]');
  await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
  await page.keyboard.press('2');
  await page.click('[data-panel="waxup"]');
  await expect.poll(() => page.evaluate(() => !!window.app.view3d.waxEditor)).toBe(true);
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.click('#btn-export-menu');
  await page.click('#btn-export-report');
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
  await expect(page.locator('#status-msg')).not.toContainText('Could not load');
  await context.setOffline(false);
});

test('a new version deployed since the download: the offline copy shows as out of date', async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // as if an earlier build had been downloaded: its record kept, this build's on-demand files not
  await page.evaluate(async () => {
    localStorage.setItem('qdp.offline', JSON.stringify({ version: 'earlier', app: '0.0.9', built: '2026-01-01', at: Date.now() }));
    const c = await caches.open('qdp-v1');
    for (const r of await c.keys()) if (/\/assets\/report-/.test(r.url)) await c.delete(r);
  });
  await page.click('#btn-settings');
  await expect(page.locator('#offline-status')).toContainText('out of date');
  await expect(page.locator('#offline-status')).toContainText('version 0.0.9 of 2026-01-01');
  await expect(page.locator('#btn-offline')).toHaveText(/^Update the offline copy \(\d+ MB\)$/);
  await expect(page.locator('#btn-settings')).toHaveClass(/notice/);
});
