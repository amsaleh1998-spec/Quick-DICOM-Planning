// The packaged program as a user starts it (the Windows build runs this on the installer's program):
// it opens its window and serves the app from inside it (cross-origin isolated, the bridge there,
// its graphics card named in Settings), and on Windows it has set itself to High performance in
// Windows' graphics settings; and, set up in its Settings, a DICOM file opened the way Explorer opens
// it (with the user's default app) opens the whole scan of its folder in the running program – then
// switched off again (unless QDP_SMOKE_KEEP_DICOM=1: the uninstaller's clean-up is tested next).
// Usage: node desktop/tests/smoke.mjs <path to the program>
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
const env = { ...process.env, QDP_USER_DATA: data, QDP_NO_MAXIMIZE: '1', QDP_RELEASES_URL: 'http://127.0.0.1:9/none', QDP_NO_OPENAS: '1' };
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
    if (list.some((t) => String(t.url).startsWith('app://') && !String(t.url).includes('__tabs'))) break;
    await sleep(500);
  }
  for (let attempt = 1; attempt <= 3 && !browser; attempt++)
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 20_000 }).catch((e) => (console.warn(e.message), null));
  if (!browser) throw new Error('the program did not open its window within a minute');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().startsWith('app://') && !p.url().includes('__tabs')) ?? (await ctx.waitForEvent('page', { timeout: 60_000 }));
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
  if (process.platform === 'darwin') {
    // the first start on a Mac greets with the trackpad guide: read, OK
    const guide = page.locator('.modal', { hasText: 'Using a Mac trackpad' });
    await guide.locator('.modal-ok').click();
    await guide.waitFor({ state: 'hidden' });
    console.log('trackpad guide shown and closed');
  }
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

    // DICOM files: switched on in Settings
    const regq = (...a) => {
      try {
        return execFileSync('reg', ['query', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    const PROG = 'HKCU\\Software\\Classes\\QuickDICOMPlanning.Dicom';
    await page.click('#btn-settings');
    await page.waitForSelector('#winapp-dicom-row:not(.hidden)', { timeout: 20_000 });
    await page.click('#winapp-dicom');
    await page.waitForFunction(() => /^On:|Windows/.test(document.getElementById('winapp-dicom-status')?.textContent ?? '') && !document.getElementById('winapp-dicom').disabled, null, { timeout: 30_000 });
    const dicomText = await page.textContent('#winapp-dicom-status');
    console.log(`DICOM files: ${dicomText}`);
    console.log(`  status: ${JSON.stringify(await page.evaluate(() => window.qdpDesktop.dicomStatus()))}`);
    if (!/^On:/.test(dicomText)) fail('Windows does not open .dcm files with the program');
    const cmd = regq(`${PROG}\\shell\\open\\command`, '/ve') ?? '';
    console.log(`open command: ${cmd.split(/\r?\n/).find((l) => /REG_SZ/.test(l))?.trim() ?? '(none)'}`);
    if (!cmd.toLowerCase().includes(want)) fail('the open command does not start this program');
    if (!regq('HKCU\\Software\\Classes\\.dcm\\OpenWithProgids', '/v', 'QuickDICOMPlanning.Dicom')) fail('not listed for .dcm files');
    await page.keyboard.press('Escape');

    // a made-up scan's file opened as Explorer opens it: the whole folder opens in the running program
    const { makeTestSeries } = await import(new URL('../../scripts/make-test-dicom.mjs', import.meta.url).href);
    const scan = join(data, 'Exported scan');
    mkdirSync(scan, { recursive: true });
    const files = makeTestSeries({ slices: 30 }).map((f) => (writeFileSync(join(scan, f.name), f.data), join(scan, f.name)));
    writeFileSync(join(scan, 'Read me.txt'), 'exported by a scanner');
    await page.evaluate(() => (window.app.vol.marked = true));
    // (with the test's settings folder: Windows starts the program with the opener's environment, and
    // only a program with the same settings folder hands the file to the one running)
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${files[12].replace(/'/g, "''")}'`], { stdio: 'inherit', env });
    await page.waitForFunction(() => window.app.vol && !window.app.vol.marked, null, { timeout: 90_000 });
    const nz = await page.evaluate(() => window.app.vol.nz);
    console.log(`double-clicked ${files[12]}: ${nz} slices open`);
    if (nz !== 30) fail(`expected the whole scan (30 slices), got ${nz}`);
    const windows = ctx.pages().filter((p) => p.url().startsWith('app://') && !p.url().includes('__tabs')).length;
    if (windows !== 1) fail(`${windows} tabs (the demo was open: the scan should have opened in its tab)`);

    if (process.env.QDP_SMOKE_KEEP_DICOM !== '1') {
      await page.click('#btn-settings');
      await page.click('#winapp-dicom');
      await page.waitForFunction(() => /^Off/.test(document.getElementById('winapp-dicom-status')?.textContent ?? ''), null, { timeout: 30_000 });
      if (regq(PROG)) fail('switched off, but still registered');
      if (regq('HKCU\\Software\\Classes\\.dcm\\OpenWithProgids', '/v', 'QuickDICOMPlanning.Dicom')) fail('switched off, but still listed for .dcm files');
      console.log('DICOM files switched off again');
    }
  }
  if (process.platform === 'darwin') {
    const { makeTestSeries } = await import(new URL('../../scripts/make-test-dicom.mjs', import.meta.url).href);
    const tabs = () => ctx.pages().filter((p) => p.url().startsWith('app://') && !p.url().includes('__tabs'));
    const shots = new URL('../test-results/', import.meta.url).pathname;
    mkdirSync(shots, { recursive: true });
    const status = () => page.evaluate(() => window.qdpDesktop.dicomStatus());
    /** Settings' switch for DICOM files, clicked: on or off, and macOS has it so */
    const turn = async (on) => {
      await page.click('#winapp-dicom');
      // macOS 26 and later ask in a window of their own: said in Settings, and "Use" clicked in it
      await page.waitForFunction(() => !document.getElementById('winapp-dicom').disabled, null, { timeout: 30_000 });
      const text = await page.textContent('#winapp-dicom-status');
      if (/^macOS now asks/.test(text)) {
        console.log(`  ${text}`);
        const use = 'tell application "System Events" to tell process "CoreServicesUIAgent" to click (first button of window 1 whose name starts with "Use")';
        for (let i = 0; ; i++) {
          try {
            execFileSync('osascript', ['-e', use], { timeout: 10_000, stdio: 'pipe' });
            break;
          } catch (e) {
            if (i >= 9) throw new Error(`macOS' question was not found: ${e.stderr || e.message}`);
            await sleep(1000);
          }
        }
      }
      await page.waitForFunction((t) => (document.getElementById('winapp-dicom-status')?.textContent ?? '').startsWith(t) && !document.getElementById('winapp-dicom').disabled, on ? 'On' : 'Off', { timeout: 30_000 });
      const st = await status();
      console.log(`DICOM files: ${await page.textContent('#winapp-dicom-status')}\n  ${JSON.stringify(st)}`);
      if (st.isDefault !== on) fail(`switched ${on ? 'on' : 'off'}, but macOS opens .dcm files with ${st.detail.app}`);
    };
    const first = await status();
    console.log(`before: ${JSON.stringify(first)}`);
    await page.click('#btn-settings');
    await page.waitForSelector('#winapp-dicom-row:not(.hidden)', { timeout: 20_000 });
    // (a Mac without another DICOM app opens them here from the start: off first, then on)
    if (first.isDefault) await turn(false);
    await turn(true);
    await page.screenshot({ path: join(shots, 'settings.png') });
    await page.keyboard.press('Escape');

    // a made-up scan's file opened as Finder opens it: the whole folder opens in the running program
    const scan = join(data, 'Exported scan');
    mkdirSync(scan, { recursive: true });
    const files = makeTestSeries({ slices: 30 }).map((f) => (writeFileSync(join(scan, f.name), f.data), join(scan, f.name)));
    writeFileSync(join(scan, 'Read me.txt'), 'exported by a scanner');
    await page.evaluate(() => (window.app.vol.marked = true));
    execFileSync('open', [files[12]], { stdio: 'inherit' });
    await page.waitForFunction(() => window.app.vol && !window.app.vol.marked, null, { timeout: 90_000 });
    const nz = await page.evaluate(() => window.app.vol.nz);
    console.log(`double-clicked ${files[12]}: ${nz} slices open`);
    if (nz !== 30) fail(`expected the whole scan (30 slices), got ${nz}`);
    if (tabs().length !== 1) fail(`${tabs().length} tabs (the demo was open: the scan should have opened in its tab)`);

    // a project opened the same way: in a tab of its own, saved to its file again
    await page.evaluate(() => (window.showSaveFilePicker = undefined));
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
    const project = join(data, 'plan.qdp');
    await dl.saveAs(project);
    execFileSync('open', [project], { stdio: 'inherit' });
    for (let i = 0; i < 60 && tabs().length < 2; i++) await sleep(500);
    const other = tabs().find((p) => p !== page);
    if (!other) throw new Error('the project did not open in a tab of its own');
    await other.waitForFunction(() => !!window.app?.vol && !!window.app.projectPath, null, { timeout: 60_000 });
    console.log(`double-clicked ${project}: open in a new tab, saves to ${await other.evaluate(() => window.app.projectPath)}`);
    await sleep(1500);
    try {
      execFileSync('screencapture', ['-x', join(shots, 'mac-window.png')], { timeout: 20_000 });
    } catch (e) {
      console.warn('no picture of the screen:', e.message);
    }

    // switched off: what opened them before does again
    await page.bringToFront();
    await page.click('#btn-settings');
    await page.waitForFunction(() => document.getElementById('winapp-dicom').checked, null, { timeout: 20_000 });
    await turn(false);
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
