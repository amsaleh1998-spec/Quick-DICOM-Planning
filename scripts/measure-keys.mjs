// Cost of the views' change keys per frame (npm run build first): node scripts/measure-keys.mjs
// The demo with a curve, 4 implants, a nerve and 14 waxup teeth, in ② Plan at 1440 × 900: every
// view renders 60 frames as if something changed each frame (an implant moved a little); reported are
// how often each of the app's change keys is built per frame and the time that takes per frame.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';

const PORT = 4196;
const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://localhost:${PORT}/`);
await page.click('[data-act="demo"]');
await page.waitForFunction(() => !!window.app.vol, null, { timeout: 120_000 });
await page.keyboard.press('2');
await page.waitForTimeout(500);
const click = async (view, fx, fy) => {
  const b = await page.evaluate((v) => { const r = window.app[v].el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }, view);
  await page.mouse.click(b[0] + b[2] * fx, b[1] + b[3] * fy);
  await page.waitForTimeout(60);
};
for (const [x, y] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) await click('planAxial', x, y);
await page.keyboard.press('Enter');
for (const fx of [0.3, 0.42, 0.58, 0.7]) {
  await page.click('#btn-add-lower');
  await click('pano', fx, 0.55);
}
await page.evaluate(() => {
  const a = window.app;
  a.nerves.push({ id: 999, name: 'n', pts: [[10, 10, 10], [20, 20, 12], [30, 25, 14]], diameter: 2, visible: true, color: [1, 1, 0] });
});
await page.click('[data-panel="waxup"]');
await page.waitForTimeout(500);
await page.click('#wax-all-lower');
await page.waitForFunction(() => window.app.wax.model.teeth.length >= 10, null, { timeout: 60_000 });
// (the Waxup panel enlarges the 3D view: back to all views)
await page.click('[data-panel="implants"]');
await page.waitForTimeout(1500);
const r = await page.evaluate(async () => {
  const a = window.app;
  const names = ['implantsKey', 'segKey', 'scansKey'];
  const calls = Object.fromEntries([...names, 'waxKey'].map((n) => [n, 0]));
  let ms = 0;
  const wrap = (obj, name, label) => {
    const f = obj[name];
    obj[name] = function (...args) {
      const t0 = performance.now();
      const v = f.apply(this, args);
      ms += performance.now() - t0;
      calls[label]++;
      return v;
    };
    return () => (obj[name] = f);
  };
  // (each key as it is built: where a render pass shares one, its inner builder)
  const inner = { implantsKey: 'makeImplantsKey', segKey: 'makeSegKey' };
  const undo = [...names.map((n) => wrap(a, n in inner && a[inner[n]] ? inner[n] : n, n)), wrap(a.wax, 'key', 'waxKey')];
  const imp = a.implants[0];
  const FRAMES = 60;
  for (let i = 0; i < FRAMES; i++) {
    imp.center = [imp.center[0] + (i % 2 ? 0.01 : -0.01), imp.center[1], imp.center[2]];
    a.changed();
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  }
  undo.forEach((u) => u());
  return { callsPerFrame: Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, +(v / FRAMES).toFixed(1)])), keyMsPerFrame: +(ms / FRAMES).toFixed(3), teeth: a.wax.model.teeth.length };
});
console.log(JSON.stringify(r, null, 2));
await browser.close();
srv.kill();
