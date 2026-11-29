// Phone version: on the 3D tile the "3D" title, the rendering label (Surface · lo – hi) and the
// reset / full-screen buttons never overlap.
import { devices } from '@playwright/test';
import { expect, test } from './fixtures';

test.use({ ...devices['iPhone 13'] });

test('phone: the 3D tile header does not overlap', async ({ page }) => {
  await page.goto('./mobile.html?ui=mobile');
  await page.locator('text=Demo').first().click();
  await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => !!window.app.view3d.modeLabelBox)).toBe(true);
  const r = await page.evaluate(() => {
    const v = window.app.view3d;
    const vb = v.el.getBoundingClientRect();
    const btns = [...(v.el as HTMLElement).querySelectorAll('.view-reset-btn, .max-btn')].map((b) => b.getBoundingClientRect());
    const [x0, x1, y] = v.modeLabelBox!;
    return { line: y, label: { l: vb.left + x0, r: vb.left + x1, t: vb.top + y - 12, b: vb.top + y + 3 }, titleRight: vb.left + v.shownHeader.right, btns };
  });
  const overlap = (a: { l: number; r: number; t: number; b: number }, b: DOMRect) => a.l < b.right && a.r > b.left && a.t < b.bottom && a.b > b.top;
  for (const b of r.btns) expect(overlap(r.label, b), JSON.stringify({ label: r.label, b })).toBe(false);
  // on the title's line it starts after the title
  if (r.line === 16) expect(r.label.l).toBeGreaterThan(r.titleRight);
});
