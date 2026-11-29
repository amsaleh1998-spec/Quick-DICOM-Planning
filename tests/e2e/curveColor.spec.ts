// The curve list in the Curve panel shows each curve in the curve's own colour – the one it is drawn
// with in the views (src/colors.ts): its dot, and the selected curve's outline.
import { clickView, expect, openDemo, test } from './fixtures';

test('the curve list uses the curve colour of the views', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('2');
  const draw = async (d: number) => {
    for (const [x, y] of [[0.22, 0.72], [0.38, 0.3], [0.62, 0.3], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y + d);
    await page.keyboard.press('Enter');
  };
  await draw(0);
  // (the list shows with two curves)
  await page.click('[data-panel="curve"]');
  await page.click('#btn-add-curve');
  await draw(0.08);
  await page.click('[data-panel="curve"]'); // (a drawn curve leads on to the implants)
  const li = page.locator('.curve-list li.sel');
  await expect(li).toBeVisible();
  const c = await li.evaluate((el) => ({
    dot: getComputedStyle(el.querySelector('.dot')!).backgroundColor,
    border: getComputedStyle(el).borderTopColor,
  }));
  // #4fb3ff
  expect(c).toEqual({ dot: 'rgb(79, 179, 255)', border: 'rgb(79, 179, 255)' });
});
