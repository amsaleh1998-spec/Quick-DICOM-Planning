// The panoramic image is computed in workers (dragging a curve point or the slab slider does not
// hold up the page): the same image as sampled on the main thread, and the view catches up.
import { clickView, expect, openDemo, test } from './fixtures';

test('the panoramic from the workers is the same image; the view shows the current one', async ({ page }) => {
  await openDemo(page);
  await page.keyboard.press('2');
  for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await clickView(page, 'planAxial', x, y);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.app.pano.ready)).toBe(true);
  const r = await page.evaluate(async () => {
    type P = {
      imgW: number;
      imgH: number;
      draft: boolean;
      computeValuesAsync(w: number, h: number, im: unknown): Promise<Float32Array> | null;
      computeValues(out: Float32Array, w: number, h: number, im: unknown): void;
    };
    const p = window.app.pano as unknown as P;
    const im = window.app.times.images()[0]; // the CBCT shown
    const out: { worker: boolean; maxDiff: number }[] = [];
    for (const draft of [true, false]) {
      p.draft = draft;
      const job = p.computeValuesAsync(p.imgW, p.imgH, im);
      const here = new Float32Array(p.imgW * p.imgH);
      p.computeValues(here, p.imgW, p.imgH, im);
      const v = job ? await job : here;
      let d = 0;
      for (let i = 0; i < v.length; i++) d = Math.max(d, Math.abs(v[i] - here[i]));
      out.push({ worker: !!job, maxDiff: d });
    }
    p.draft = false;
    return out;
  });
  expect(r).toEqual([
    { worker: true, maxDiff: 0 },
    { worker: true, maxDiff: 0 },
  ]);
  // a thicker slab: the view's image catches up
  await page.evaluate(() => {
    const s = document.getElementById('slab') as HTMLInputElement;
    s.value = '20';
    s.dispatchEvent(new Event('input'));
  });
  await expect.poll(() => page.evaluate(() => window.app.pano.ready)).toBe(true);
});
