// The second AI model (each tooth on its own, pulp): the dialog's two choices with their credits, its
// result over the jaws' and the other way round, the segment list per jaw, export, project, undo.
import { expect, openDemo, test } from './fixtures';
import type { Page } from '@playwright/test';

/** Made-up results on the demo scan's label grid: jaws (first model) and teeth (second model). */
async function apply(page: Page, what: 'jaws' | 'teeth') {
  await page.evaluate(async (w) => {
    const a = window.app, g = a.seg;
    const n = g.nx * g.ny * g.nz;
    const cls = new Uint8Array(n);
    const counts = new Array(256).fill(0);
    const E = a.vol.extent as number[];
    for (let k = 0, o = 0; k < g.nz; k++)
      for (let j = 0; j < g.ny; j++)
        for (let i = 0; i < g.nx; i++, o++) {
          const x = i * g.gs[0] - E[0] / 2, y = j * g.gs[1] - E[1] / 2, z = k * g.gs[2] - E[2] / 2;
          let c = 0;
          if (Math.abs(y) < 5) {
            // teeth of 7 mm beside each other, three on either side; bone above and below them
            const t = Math.floor(Math.abs(x) / 7) + 1;
            const upper = z > 0;
            const h = Math.abs(z);
            if (t <= 3 && h > 0.5 && h < 12) {
              if (w === 'jaws') c = upper ? 3 : 4;
              else {
                c = (upper ? (x < 0 ? 10 : 20) : x < 0 ? 40 : 30) + t;
                if (!upper && Math.abs((Math.abs(x) % 7) - 3.5) < 1 && Math.abs(y) < 1 && h > 4) c = 102;
                if (c === 11 && h < 5) c = 103;
              }
            } else if (h >= 12 && h < 18 && t <= 4 && w === 'jaws') c = upper ? 1 : 2;
          }
          cls[o] = c;
          counts[c]++;
        }
    const res = { cls, margin: new Uint8Array(n).fill(120), counts };
    await new Promise<void>((done) => (w === 'jaws' ? a.applyAiSegmentation(res, 'DentalSegmentator', null, () => done()) : a.applyTeethSegmentation(res, 'TotalSegmentator', () => done())));
  }, what);
  await page.waitForTimeout(300);
}
const names = (page: Page) => page.evaluate(() => (window.app.seg.segments as { name: string }[]).map((s) => s.name));
const TEETH = ['13', '12', '11', '21', '22', '23', '43', '42', '41', '31', '32', '33'].map((t) => `Tooth ${t}`);

test('the dialog offers both models, each with its credits, and remembers the choice', async ({ page }) => {
  await openDemo(page);
  await page.click('[data-panel="segments"]');
  await expect(page.locator('#panel-seg')).toContainText('TotalSegmentator');
  await page.click('#btn-ai-seg');
  const dlg = page.locator('.ai-seg');
  await expect(dlg.locator('input[value="dentalsegmentator"]')).toBeChecked();
  await expect(dlg.getByText('Gauthier Dot et al.')).toBeVisible();
  await expect(dlg.getByText('Maxilla only')).toBeVisible();
  await dlg.locator('input[value="totalsegmentator-teeth"]').check();
  const credit = dlg.locator('.ai-credit:visible');
  await expect(credit).toHaveCount(1);
  for (const t of ['Jakob Wasserthal', 'Apache-2.0', 'ToothFairy3', 'non-commercial', 'CC BY-NC-SA', 'nnU-Net', 'For demonstration and educational purposes only']) await expect(credit).toContainText(t);
  await expect(credit.locator('a[href="https://github.com/wasserth/TotalSegmentator"]')).toBeVisible();
  await expect(dlg.getByText('Maxilla only')).toBeHidden();
  await expect(dlg.getByText('has not learnt the pulp')).toBeVisible();
  await expect(dlg.locator('#ai-est')).toContainText('to find the teeth');
  await page.keyboard.press('Escape');
  await page.click('#btn-ai-seg');
  await expect(dlg.locator('input[value="totalsegmentator-teeth"]')).toBeChecked();
});

test('single teeth replace the teeth in one piece, whichever model runs first; the jaws stay', async ({ page }) => {
  await openDemo(page);
  await apply(page, 'jaws');
  expect(await names(page)).toEqual(['Maxilla & upper skull', 'Mandible', 'Upper teeth', 'Lower teeth']);
  await apply(page, 'teeth');
  const both = ['Maxilla & upper skull', 'Mandible', ...TEETH, 'Lower pulp', 'Upper crowns & bridges'];
  expect(await names(page)).toEqual(both);
  // one undo step
  await page.evaluate(() => window.app.undo());
  expect(await names(page)).toEqual(['Maxilla & upper skull', 'Mandible', 'Upper teeth', 'Lower teeth']);
  await page.evaluate(() => window.app.redo());
  // the jaws again: the single teeth stay
  await apply(page, 'jaws');
  expect((await names(page)).sort()).toEqual([...both].sort());
  expect(await page.evaluate(() => (window.app.seg.segments as { voxels: number }[]).every((s) => s.voxels > 0))).toBe(true);
  // each with the name of the model that made it
  expect(await page.evaluate(() => (window.app.seg.segments as { name: string; ai: { model: string } }[]).filter((s) => /Tooth|Mandible/.test(s.name)).map((s) => s.ai.model).filter((m, i, l) => l.indexOf(m) === i))).toEqual(['TotalSegmentator', 'DentalSegmentator']);
});

test('the list has one row per jaw that opens to the teeth; export and alignment know a jaw’s teeth', async ({ page }) => {
  await openDemo(page);
  await apply(page, 'teeth');
  await page.click('[data-panel="segments"]');
  const rows = page.locator('#seg-list li');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('Upper teeth');
  await rows.first().locator('.seg-open').click();
  await expect(rows).toHaveCount(10);
  await expect(rows.nth(3)).toContainText('Tooth 11');
  // the numbers can be read (not cut off)
  expect(await page.locator('#seg-list .name').evaluateAll((l) => l.filter((e) => /Tooth/.test(e.textContent!) && e.scrollWidth > e.clientWidth).length)).toBe(0);
  // a jaw's switch is for all its teeth
  const shown = () => page.evaluate(() => (window.app.seg.segments as { name: string; visible: boolean }[]).filter((s) => /Tooth [12]/.test(s.name) && s.visible).length);
  await rows.first().locator('[data-act="3d"]').click();
  expect(await shown()).toBe(0);
  await rows.first().locator('[data-act="3d"]').click();
  expect(await shown()).toBe(6);
  await rows.nth(3).click();
  await expect(page.locator('#seg-name')).toHaveValue('Tooth 11');
  // a tooth picked elsewhere (the jaw closed) opens its jaw
  await rows.first().locator('.seg-open').click();
  await page.evaluate(() => window.app.selectSegment(window.app.seg.segments.find((s: { name: string }) => s.name === 'Tooth 42').id));
  await expect(page.locator('#seg-list li.sel')).toContainText('Tooth 42');

  await page.click('#btn-export-menu');
  await page.click('#btn-export-stl');
  const stl = page.locator('.modal').last();
  await expect(stl).toContainText('Upper teeth in one piece');
  await expect(stl).toContainText('Tooth 33');
  await page.keyboard.press('Escape');
  const jaw = await page.evaluate(() => {
    const t = window.app.seg.jawTeeth('upper');
    return { name: t.name, n: t.group.length, more: t.voxels > window.app.seg.segments[0].voxels * 4 };
  });
  expect(jaw).toEqual({ name: 'Upper teeth', n: 7, more: true });
});

test('single teeth are saved with the project and there again', async ({ page }) => {
  // (a plain download instead of the browser's save dialog)
  await page.addInitScript(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
  await openDemo(page);
  await apply(page, 'jaws');
  await apply(page, 'teeth');
  const state = () => page.evaluate(() => (window.app.seg.segments as { name: string; voxels: number; ai: unknown }[]).map((s) => [s.name, s.voxels, s.ai]));
  const before = await state();
  expect(before).toHaveLength(16);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
  const file = test.info().outputPath('teeth.qdp');
  await dl.saveAs(file);
  await page.goto('./');
  await page.setInputFiles('#project-input', file);
  await page.waitForFunction(() => window.app.seg.segments.length > 0, null, { timeout: 60_000 });
  await expect.poll(state).toEqual(before); // (the volumes are counted again)
  await page.click('[data-panel="segments"]');
  await expect(page.locator('#seg-list li')).toHaveCount(6);
  // a tooth can be picked in it
  await page.evaluate(() => window.app.selectSegment(window.app.seg.segments.find((s: { name: string }) => s.name === 'Tooth 11').id));
  await expect(page.locator('#seg-list li.sel')).toContainText('Tooth 11');
});
