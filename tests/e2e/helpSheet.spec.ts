// The help sheet reads easily: two balanced columns of whole sections (not three narrow ones that
// wrap every few words), little scrolling in a 1440 × 900 window, one column in a narrow one.
import { expect, test } from './fixtures';

test('help sheet: two balanced columns, little scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./');
  await page.click('#btn-help');
  const m = await page.locator('.help-sheet').evaluate((el) => {
    const secs = [...el.querySelectorAll('.help-cols section')].map((s) => s.getBoundingClientRect());
    const lefts = [...new Set(secs.map((r) => Math.round(r.left)))];
    const bottom = (x: number) => Math.max(...secs.filter((r) => Math.round(r.left) === x).map((r) => r.bottom));
    const dd = [...el.querySelectorAll('dd')].map((d) => d.getBoundingClientRect().height);
    return { cols: lefts.length, colHeights: lefts.map(bottom), scroll: el.scrollHeight, client: el.clientHeight, ddWide: el.querySelector('dd')!.getBoundingClientRect().width, oneLine: dd.filter((h) => h < 22).length / dd.length };
  });
  expect(m.cols).toBe(2);
  // the columns end within a few rows of each other
  expect(Math.abs(m.colHeights[0] - m.colHeights[1])).toBeLessThan(160);
  expect(m.scroll).toBeLessThan(m.client * 1.35);
  expect(m.ddWide).toBeGreaterThan(300);
  expect(m.oneLine).toBeGreaterThan(0.55);

  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 820, height: 700 });
  await page.click('#btn-help');
  expect(await page.locator('.help-cols section').evaluateAll((s) => new Set(s.map((e) => Math.round(e.getBoundingClientRect().left))).size)).toBe(1);
});
