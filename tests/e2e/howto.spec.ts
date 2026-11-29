// Instructions are not hover-only: picking a tool whose tooltip says how to use it (the ruler, a
// segment preset, the nerve tool …) shows that in the status bar – also on a touch screen.
import { expect, openDemo, test } from './fixtures';

test('a tool tapped or clicked shows how to use it in the status bar', async ({ page }) => {
  await openDemo(page);
  await page.click('#btn-ruler');
  await expect(page.locator('#status-msg')).toContainText('Ruler: click the first point, then the second');
  await page.keyboard.press('Escape');
  await page.click('[data-panel="segments"]');
  await page.click('[data-seg-preset="1"]');
  await expect(page.locator('#status-msg')).toContainText('click the mandible in the 3D view or a slice');
  // every marked control has the text to show
  const missing = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-howto]')].filter((e) => !(e.dataset.howto || e.title)).length);
  expect(missing).toBe(0);
});

test.describe('touch', () => {
  test.use({ hasTouch: true });
  test('a tap shows it too', async ({ page }) => {
    await openDemo(page);
    await page.tap('#btn-ruler');
    await expect(page.locator('#status-msg')).toContainText('Ruler: click the first point');
  });
});
