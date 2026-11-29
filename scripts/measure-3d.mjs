// 3D view frame times and images (npm run build first): node scripts/measure-3d.mjs
// The demo in the 3D view, enlarged (1440 × 900 window): for surface, translucent and MIP rendering,
// and surface with a bone segment, the time of a full-quality frame (the GPU waited for: a pixel is
// read back) and of a
// draft frame. OUT=<dir> also saves each image (PNG) – run before and after a change and compare
// them pixel by pixel (COMPARE=<dir of the other run>: prints the largest and mean difference).
// Without a graphics card (as here) the GPU is emulated in software: much slower than real ones,
// but the proportions between versions hold.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PORT = 4194;
const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://localhost:${PORT}/`);
await page.click('[data-act="demo"]');
await page.waitForFunction(() => !!window.app.vol, null, { timeout: 120_000 });
await page.evaluate(() => {
  const a = window.app;
  if (!a.view3d.el.classList.contains('max')) a.toggleMaximize(a.view3d, false);
  a.changed();
});
await new Promise((r) => setTimeout(r, 1500));
// (the volume texture may still be in preparation)
await page.waitForFunction(() => window.app.view3d.texVolId === window.app.vol.id, null, { timeout: 60_000 });

const out = {};
const images = {};
const cases = [
  ['surface', false],
  ['translucent', false],
  ['mip', false],
  ['surface+segment', true],
];
for (const [name, seg] of cases) {
  const r = await page.evaluate(
    async ([name, seg]) => {
      const a = window.app;
      const v = a.view3d;
      if (seg && !a.seg.segments.length) {
        // a bone segment, grown from a voxel of the mandible's cortex
        const vol = a.vol;
        let best = 0;
        const cz = Math.floor(vol.nz * 0.3);
        for (let j = 0; j < vol.ny; j++)
          for (let i = 0; i < vol.nx; i++) {
            const k = cz * vol.nx * vol.ny + j * vol.nx + i;
            if (vol.data[k] > 1700 && vol.data[k] < 1900 && Math.abs(i - vol.nx / 2) < 4) best = k;
          }
        const i = best % vol.nx, j = Math.floor(best / vol.nx) % vol.ny;
        a.newSegment(1);
        a.growAt([i * vol.spacing[0], j * vol.spacing[1], cz * vol.spacing[2]]);
        await new Promise((r) => setTimeout(r, 1500));
        a.setSegTool(null);
      }
      // (at the old fixed size, so images and times compare between versions: no adapting here)
      v.measureFrame = () => {};
      v.budget = 900_000;
      a.vr.mode = name === 'surface+segment' ? 'surface' : name;
      a.changed();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const gl = v.gl;
      const time = (draft) => {
        v.draft = draft;
        v.lastKey = '';
        const ts = [];
        for (let n = 0; n < 5; n++) {
          v.lastKey = '';
          v.draft = draft;
          const t0 = performance.now();
          v.render();
          // (Chrome's gl.finish() does not wait; reading a pixel back does)
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
          ts.push(performance.now() - t0);
        }
        ts.sort((x, y) => x - y);
        return Math.round(ts[2]);
      };
      const draft = time(true);
      const full = time(false);
      v.draft = false;
      v.lastKey = '';
      const c = v.capture();
      return { name, full, draft, pixels: `${v.glCanvas.width}×${v.glCanvas.height}`, png: c.toDataURL('image/png') };
    },
    [name, seg],
  );
  out[name] = { fullFrame: r.full, draftFrame: r.draft, pixels: r.pixels };
  images[name] = r.png;
}
// rotating the view by dragging (surface rendering): frames per second, the longest frame gap, the
// draft image's pixels, and after letting go the time until the full-quality frame is drawn
await page.evaluate(() => {
  const v = window.app.view3d;
  delete v.measureFrame; // (adapting again, from the class)
  window.__frames = [];
  const tick = (t) => (window.__frames.push(t), requestAnimationFrame(tick));
  requestAnimationFrame(tick);
  window.app.vr.mode = 'surface';
  window.app.changed();
});
await new Promise((r) => setTimeout(r, 4000));
{
  const box = await page.evaluate(() => { const b = window.app.view3d.el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
  await page.mouse.move(box[0], box[1]);
  const t0 = await page.evaluate(() => performance.now());
  await page.mouse.down();
  const px = [];
  for (let i = 1; i <= 60; i++) {
    await page.mouse.move(box[0] + 120 * Math.sin(i / 10), box[1] + 40 * Math.sin(i / 17));
    await new Promise((r) => setTimeout(r, 25));
    if (i % 10 === 0) px.push(await page.evaluate(() => window.app.view3d.glCanvas.width * window.app.view3d.glCanvas.height));
  }
  await page.mouse.up();
  const t1 = await page.evaluate(() => performance.now());
  await new Promise((r) => setTimeout(r, 6000));
  const f = await page.evaluate(([t0, t1]) => {
    const fr = window.__frames.filter((t) => t >= t0 && t <= t1);
    const gaps = fr.slice(1).map((t, i) => t - fr[i]);
    const after = window.__frames.filter((t) => t > t1);
    const ag = after.slice(1).map((t, i) => t - after[i]);
    return { fps: Math.round((10 * (fr.length - 1) * 1000) / (fr[fr.length - 1] - fr[0])) / 10, maxGap: Math.round(Math.max(...gaps)), afterReleaseMaxGap: Math.round(Math.max(0, ...ag)) };
  }, [t0, t1]);
  out.rotateDrag = { ...f, draftPixels: Math.max(...px), fullPixels: await page.evaluate(() => window.app.view3d.glCanvas.width * window.app.view3d.glCanvas.height) };
}
console.log(JSON.stringify(out, null, 2));
if (process.env.OUT) {
  mkdirSync(process.env.OUT, { recursive: true });
  for (const [k, png] of Object.entries(images)) writeFileSync(join(process.env.OUT, `${k}.png`), Buffer.from(png.split(',')[1], 'base64'));
}
if (process.env.COMPARE) {
  // pixel by pixel, in the page: the largest and the mean channel difference per image
  for (const k of Object.keys(images)) {
    const other = 'data:image/png;base64,' + readFileSync(join(process.env.COMPARE, `${k}.png`)).toString('base64');
    const d = await page.evaluate(
      async ([a, b]) => {
        const load = (src) => new Promise((r) => { const im = new Image(); im.onload = () => r(im); im.src = src; });
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        if (ia.width !== ib.width || ia.height !== ib.height) return { size: 'differs' };
        const px = (im) => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
        const pa = px(ia), pb = px(ib);
        let max = 0, sum = 0, over2 = 0;
        for (let i = 0; i < pa.length; i++) {
          if (i % 4 === 3) continue;
          const e = Math.abs(pa[i] - pb[i]);
          max = Math.max(max, e);
          sum += e;
          if (e > 2) over2++;
        }
        return { maxDiff: max, meanDiff: +(sum / ((pa.length / 4) * 3)).toFixed(4), channelsOver2: over2 };
      },
      [images[k], other],
    );
    console.log(k, JSON.stringify(d));
  }
}
await browser.close();
srv.kill();
