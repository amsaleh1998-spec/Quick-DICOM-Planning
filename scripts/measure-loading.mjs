// DICOM loading speed and memory of the built app (npm run build first):
//   node scripts/measure-loading.mjs
// A folder with two uncompressed series of 512 × 512 × 300 (16-bit, ~150 MB each) – the larger
// opens, the other is only read – is loaded through the file input in a headless Chromium. Reported:
// the time until the volume is there, and the browser's peak memory meanwhile (all its processes,
// resident, polled every 50 ms) above what it used before.
import { chromium } from '@playwright/test';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTestSeries } from './make-test-dicom.mjs';

const DIR = join(tmpdir(), 'qdp-loading-bench');
if (!existsSync(DIR) || readdirSync(DIR).length < 550) {
  mkdirSync(DIR, { recursive: true });
  const write = (files) => files.forEach((f) => writeFileSync(join(DIR, f.name), f.data));
  write(makeTestSeries({ cols: 512, rows: 512, slices: 300, prefix: 'A', uid: '1.2.3.4.1', voxel: (x, y, z) => (Math.hypot(x - 90, y - 90, z - 50) < 40 ? 1200 : -900) }));
  write(makeTestSeries({ cols: 512, rows: 512, slices: 260, prefix: 'B', uid: '1.2.3.4.2', voxel: () => 0 }));
}
const files = readdirSync(DIR).map((f) => join(DIR, f));

const PORT = 4195;
const srv = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch();
/** resident memory of the browser's processes (MB) – the only Chromium running */
const rss = () =>
  execSync('ps -eo rss=,comm=')
    .toString()
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([, c]) => /chrom|headless/i.test(c ?? ''))
    .reduce((a, [kb]) => a + Number(kb), 0) / 1024;
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://localhost:${PORT}/`);
await new Promise((r) => setTimeout(r, 1500));
const before = rss();
let peak = before;
const poll = setInterval(() => (peak = Math.max(peak, rss())), 50);
const t0 = Date.now();
await page.setInputFiles('#file-input', files);
await page.waitForFunction(() => !!window.app.vol, null, { timeout: 300_000 });
const t1 = Date.now();
clearInterval(poll);
const dims = await page.evaluate(() => [window.app.vol.nx, window.app.vol.ny, window.app.vol.nz].join('×'));
console.log(JSON.stringify({ files: files.length, volume: dims, seconds: (t1 - t0) / 1000, peakMemoryAboveStartMB: Math.round(peak - before) }, null, 2));
await browser.close();
srv.kill();
