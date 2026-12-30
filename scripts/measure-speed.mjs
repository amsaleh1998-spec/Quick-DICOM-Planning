// Speed measurements of the built app (npm run build first): node scripts/measure-speed.mjs
// A headless Chromium (no graphics card: WebGL in software) at 1440 × 900 with the demo volume.
// What is measured, all in milliseconds unless noted:
// - demo: the longest freeze while it opens (longest task), from the click until the volume is there,
//   and from then until the first frame of every view;
// - panoramic: its image computed at draft and at full quality (main-thread time per redraw, and the
//   time until the image is there);
// - curve drag / slab slider: frames per second while dragging, and the longest frame gap at the
//   start, during and after (the full-quality refine) – a hitch;
// - slice scrolling: render time per view; window / level: frames per second while right-dragging.
// ISOLATED=1: the page cross-origin isolated, as the installed app is (its service worker adds the
// headers) – shared memory between the page and its workers.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';

const PORT = 4198;
const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(2500);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
if (process.env.ISOLATED) {
  await page.route('**/*', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, headers: { ...r.headers(), 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } });
  });
}
await page.addInitScript(() => {
  // every frame's time and every long task, from the start
  const w = window;
  w.__frames = [];
  w.__long = [];
  const tick = (t) => {
    w.__frames.push(t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push({ t: e.startTime, d: e.duration }))).observe({ type: 'longtask', buffered: true });
});
const out = {};
const r1 = (x) => Math.round(x * 10) / 10;
const now = () => page.evaluate(() => performance.now());
/** frames between two times: fps, longest gap, and the longest gap in the first / last part */
const frames = (t0, t1, edge = 400) =>
  page.evaluate(
    ([t0, t1, edge]) => {
      const f = window.__frames.filter((t) => t >= t0 && t <= t1);
      const gaps = f.slice(1).map((t, i) => t - f[i]);
      const gapIn = (a, b) => Math.max(0, ...f.slice(1).map((t, i) => (f[i] >= a && f[i] < b ? t - f[i] : 0)));
      return {
        fps: Math.round((10 * (f.length - 1) * 1000) / Math.max(1, f[f.length - 1] - f[0])) / 10,
        maxGap: Math.round(Math.max(0, ...gaps)),
        startGap: Math.round(gapIn(t0, t0 + edge)),
        endGap: Math.round(gapIn(t1 - edge, t1)),
      };
    },
    [t0, t1, edge],
  );
const idle = async (ms = 1200) => {
  await wait(ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};

await page.goto(`http://localhost:${PORT}/`);
await wait(500);
out.isolated = await page.evaluate(() => self.crossOriginIsolated === true);

// ---- demo ----------------------------------------------------------------------------------
const tc = await now();
await page.click('[data-act="demo"]');
await page.waitForFunction(() => !!window.app.vol, null, { timeout: 120_000 });
const tv = await now();
// then the first frames of every view (the 3D view uploads the volume): the longest freeze there
await wait(3000);
const after = await page.evaluate((t0) => {
  const l = window.__long.filter((x) => x.t >= t0);
  return { longestTask: Math.max(0, ...l.map((x) => x.d)), settled: l.length ? Math.max(...l.map((x) => x.t + x.d)) - t0 : 0 };
}, tv);
const before = await page.evaluate(([a, b]) => Math.max(0, ...window.__long.filter((l) => l.t >= a && l.t < b).map((l) => l.d)), [tc, tv]);
out.demo = {
  clickToVolume: Math.round(tv - tc),
  longestTaskUntilVolume: Math.round(before),
  volumeToSettled: Math.round(after.settled),
  longestTaskAfterVolume: Math.round(after.longestTask),
};

// ---- Plan + a curve --------------------------------------------------------------------------
await page.keyboard.press('2');
await idle(800);
const inAxial = (fx, fy) =>
  page.evaluate(
    ([fx, fy]) => {
      const b = window.app.planAxial.el.getBoundingClientRect();
      return [b.x + b.width * fx, b.y + b.height * fy];
    },
    [fx, fy],
  );
for (const [fx, fy] of [[0.22, 0.72], [0.27, 0.45], [0.38, 0.3], [0.5, 0.26], [0.62, 0.3], [0.73, 0.45], [0.78, 0.72]]) {
  const [x, y] = await inAxial(fx, fy);
  await page.mouse.click(x, y);
  await wait(60);
}
await page.keyboard.press('Enter');
await idle(2500);

// ---- panoramic redraw -------------------------------------------------------------------------
out.pano = await page.evaluate(async () => {
  // main-thread time of one panoramic image, and the time until it is there (computed in workers
  // where the app does that: the image arrives later, without holding up the page)
  const p = window.app.pano;
  const time = async (draft) => {
    const main = [], total = [];
    for (let i = 0; i < 5; i++) {
      p.draft = draft;
      const t0 = performance.now();
      const job = p.computeValuesAsync ? p.computeValuesAsync(p.imgW, p.imgH) : null;
      const t1 = performance.now();
      if (job) await job;
      else p.computeValues(new Float32Array(p.imgW * p.imgH), p.imgW, p.imgH);
      const t2 = performance.now();
      main.push(job ? t1 - t0 : t2 - t0);
      total.push(t2 - t0);
    }
    p.draft = false;
    const med = (a) => Math.round(a.sort((x, y) => x - y)[2]);
    return { mainThread: med(main), untilImage: med(total) };
  };
  return { size: `${p.imgW}×${p.imgH}`, draft: await time(true), full: await time(false) };
});
await idle(800);

// ---- curve point drag ------------------------------------------------------------------------
{
  const pt = await page.evaluate(() => {
    const v = window.app.planAxial;
    const s = v.fromAB(window.app.curve.ctrl[3]);
    const b = v.el.getBoundingClientRect();
    return [b.x + s[0], b.y + s[1]];
  });
  await page.mouse.move(pt[0], pt[1]);
  const t0 = await now();
  await page.mouse.down();
  for (let i = 1; i <= 90; i++) {
    await page.mouse.move(pt[0] + 25 * Math.sin(i / 9), pt[1] + 18 * Math.sin(i / 14));
    await wait(16);
  }
  await page.mouse.up();
  const t1 = await now();
  await idle(1200);
  const t2 = await now();
  out.curveDrag = { ...(await frames(t0, t1)), afterRelease: (await frames(t1, t2)).maxGap };
}

// ---- slab slider ---------------------------------------------------------------------------------
{
  const t0 = await now();
  for (let i = 0; i < 90; i++) {
    await page.evaluate((v) => {
      const s = document.getElementById('slab');
      s.value = String(v);
      s.dispatchEvent(new Event('input'));
    }, 8 + Math.round(10 * Math.abs(Math.sin(i / 10))));
    await wait(16);
  }
  const t1 = await now();
  await idle(1200);
  const t2 = await now();
  out.slabSlider = { ...(await frames(t0, t1)), afterRelease: (await frames(t1, t2)).maxGap };
}

// ---- slice scrolling: render time per view ----------------------------------------------------
{
  await page.evaluate(() => {
    window.__rt = {};
    for (const v of window.app.views) {
      const r = v.render.bind(v);
      v.render = () => {
        const t = performance.now();
        r();
        const d = performance.now() - t;
        const k = v.title || v.constructor.name;
        (window.__rt[k] ??= []).push(d);
      };
    }
  });
  const [x, y] = await inAxial(0.5, 0.5);
  await page.mouse.move(x, y);
  const t0 = await now();
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, i < 20 ? 100 : -100);
    await wait(30);
  }
  const t1 = await now();
  await idle(600);
  const per = await page.evaluate(() => {
    const o = {};
    for (const [k, ds] of Object.entries(window.__rt)) {
      ds.sort((a, b) => a - b);
      o[k] = Math.round(10 * ds[Math.floor(ds.length * 0.9)]) / 10;
    }
    return o;
  });
  out.sliceScroll = { fps: (await frames(t0, t1)).fps, p90RenderPerView: per };
}

// ---- window / level ----------------------------------------------------------------------------------
{
  await page.evaluate(() => (window.app.rightDrag = 'wl'));
  const [x, y] = await inAxial(0.5, 0.5);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  const t0 = await now();
  for (let i = 0; i < 60; i++) {
    await page.mouse.move(x + 3 * i, y + 2 * i);
    await wait(16);
  }
  const t1 = await now();
  await page.mouse.up({ button: 'right' });
  const f = await frames(t0, t1);
  out.windowLevel = { fps: f.fps, maxGap: f.maxGap };
}

console.log(JSON.stringify(out, null, 2));
void r1;
await browser.close();
srv.kill();
