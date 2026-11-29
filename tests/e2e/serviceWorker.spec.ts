// The service worker (the other tests block it): cross-origin isolation, the files of earlier builds
// deleted when a new worker takes over, and the app starting with the network cut.
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'allow' });

const controlled = () => !!navigator.serviceWorker.controller;

test('service worker: isolated pages, earlier builds pruned, the app starts offline', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.goto('./');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(controlled);
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);

  // a file of an earlier build in the cache; then a new worker takes over (as after a deploy)
  await page.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    const c = await caches.open('qdp-v1');
    await c.put(new Request('./assets/old-AAAAAAAA.js'), new Response('// an earlier build'));
  });
  await page.reload();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(async () => !!(await (await caches.open('qdp-v1')).match('./assets/old-AAAAAAAA.js'))), { timeout: 20_000 })
    .toBe(false);
  // the current build's files stay
  await page.reload();
  await page.waitForFunction(controlled);
  const kept = await page.evaluate(async () => (await (await caches.open('qdp-v1')).keys()).map((r) => new URL(r.url).pathname).filter((p) => p.includes('/assets/')).length);
  expect(kept).toBeGreaterThan(0);

  // the network cut: the page and its files come from the cache
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => !!(window as unknown as { app?: unknown }).app, null, { timeout: 20_000 });
  await expect(page.locator('[data-act="demo"]')).toBeVisible();
  await context.setOffline(false);
});
