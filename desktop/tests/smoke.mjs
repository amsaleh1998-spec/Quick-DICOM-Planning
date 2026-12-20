// The packaged program as a user starts it (the Windows build runs this on the installer's program):
// it opens its window and serves the app from inside it (cross-origin isolated, the bridge there,
// its graphics card named in Settings), and on Windows it has set itself to High performance in
// Windows' graphics settings. Usage: node desktop/tests/smoke.mjs <path to the program>
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exe = process.argv[2];
if (!exe) throw new Error('usage: node smoke.mjs <program>');
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  console.error(`FAILED: ${msg}`);
  process.exitCode = 1;
};

const data = mkdtempSync(join(tmpdir(), 'qdp-smoke-'));
const env = { ...process.env, QDP_USER_DATA: data, QDP_NO_MAXIMIZE: '1', QDP_RELEASES_URL: 'http://127.0.0.1:9/none' };
delete env.NODE_OPTIONS;
const child = spawn(exe, [`--remote-debugging-port=${PORT}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { env, stdio: 'inherit' });
let exited = null;
child.on('exit', (code) => (exited = code));
child.on('error', (e) => {
  console.error(e.message);
  exited = -1;
});

let browser = null;
try {
  // its window's page first (connecting while the window is still being made can stall), then connect
  for (let i = 0; i < 120; i++) {
    if (exited !== null) throw new Error(`the program exited (code ${exited})`);
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => []);
    if (list.some((t) => String(t.url).startsWith('app://'))) break;
    await sleep(500);
  }
  for (let attempt = 1; attempt <= 3 && !browser; attempt++)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 20_000 }).catch((e) => (console.warn(e.message), null));
  if (!browser) throw new Error('the program did not open its window within a minute');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().startsWith('app://')) ?? (await ctx.waitForEvent('page', { timeout: 60_000 }));
  await page.waitForFunction(() => !!window.app && !!document.getElementById('winapp-gpu')?.textContent, null, { timeout: 60_000 });
  const r = await page.evaluate(() => ({
    origin: location.origin,
    isolated: crossOriginIsolated,
    bridge: 'qdpDesktop' in window,
    worker: !!navigator.serviceWorker?.controller,
    gpu: document.getElementById('winapp-gpu').textContent,
    version: document.getElementById('winapp-status').textContent,
  }));
  console.log(JSON.stringify(r, null, 2));
  if (r.origin !== 'app://quickdicom') fail(`served from ${r.origin}`);
  if (!r.isolated) fail('not cross-origin isolated');
  if (!r.bridge) fail('no bridge to the program');
  if (r.worker) fail('a service worker is running');
  // the demo opens (the app's files, its workers and codecs are all inside the program)
  await page.click('[data-act="demo"]');
  await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
  console.log('demo opened');
  if (process.platform === 'win32') {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences'], { encoding: 'utf8' });
    const want = (exe.includes(':') ? exe : join(process.cwd(), exe)).replace(/\//g, '\\').toLowerCase();
    const line = out.split(/\r?\n/).find((l) => l.toLowerCase().includes(want)) ?? '';
    console.log(`graphics preference: ${line.trim() || '(none)'}`);
    if (!/GpuPreference=2;/.test(line)) fail('the program did not set itself to High performance');
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
} finally {
  await browser?.close().catch(() => {});
  if (exited === null) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        /* already gone */
      }
    } else child.kill();
  }
}
console.log(process.exitCode ? 'smoke test failed' : 'smoke test passed');
