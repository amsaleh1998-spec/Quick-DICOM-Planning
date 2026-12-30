// One visual language: small text in four sizes only, the Waxup panel styled like the others (no
// orange accent, no capital-letter tabs), and the app's own dialogs instead of the browser's.
import { clickView, expect, openDemo, test } from './fixtures';

test('small text uses the type scale; the Waxup panel looks like the others', async ({ page }) => {
  await openDemo(page);
  for (const [x, y] of [[0.25, 0.6], [0.4, 0.35], [0.6, 0.35], [0.75, 0.6]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await page.click('[data-panel="waxup"]');
  await expect(page.locator('[data-wtab="simple"]')).toBeVisible();
  // every visible text between 10 and 13 px is one of the scale's sizes
  const sizes = await page.evaluate(() => {
    const out = new Set<number>();
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (!el.offsetParent || !el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px >= 10 && px <= 13) out.add(px);
    }
    return [...out].sort();
  });
  for (const s of sizes) expect([10, 11, 12, 13]).toContain(s);
  // tabs in normal case, the active one marked in the app's accent (not orange)
  const tab = () =>
    page.locator('[data-wtab].active').evaluate((b) => {
      const cs = getComputedStyle(b);
      return { transform: cs.textTransform, border: cs.borderBottomColor };
    });
  expect((await tab()).transform).toBe('none');
  const accent = await page.evaluate(() => {
    const d = document.createElement('div');
    d.style.color = 'var(--accent)';
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  });
  // (the panel has just loaded: the underline may still be fading in)
  await expect.poll(async () => (await tab()).border).toBe(accent);
  const chosen = await page.locator('#panel-waxup .wax-big button.active').first().evaluate((b) => getComputedStyle(b).color);
  expect(chosen).not.toMatch(/255, 174, 115/);
});
