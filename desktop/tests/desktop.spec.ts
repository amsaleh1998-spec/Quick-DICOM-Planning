// The Windows and Mac program (Electron): the app served from inside it (cross-origin isolated, no service
// worker, no offline download), its version in Settings, new versions looked for at start and only
// announced (Download opens the installer in the browser; Later), the look-up switched off, and a
// project handed over on the command line – at start and to the running program – and a DICOM file
// handed over the same way, which opens with the whole scan of its folder. An implant library imports
// and stays; closing with unsaved changes asks (Save / Don't save / Cancel); a project opened from its
// file is saved to that file again.
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DESKTOP = join(__dirname, '..');
const ELECTRON = createRequire(join(DESKTOP, 'package.json'))('electron') as unknown as string;
/** the program's version (read from it) */
let VERSION = '';

/** A stand-in for GitHub's "latest release" answer, counting the requests. */
let release: { tag_name: string } & Record<string, unknown> = { tag_name: 'v99.0.1' };
let requests = 0;
let server: Server;
let releasesUrl = '';
test.beforeAll(async () => {
  server = createServer((_req, res) => {
    requests++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(release));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  releasesUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/latest`;
});
test.afterAll(() => server.close());

const newRelease = (tag: string) => ({
  tag_name: `v${tag}`,
  html_url: `https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/tag/v${tag}`,
  published_at: '2026-12-19T10:00:00Z',
  body: 'Safety margin follows the implant.\n<!-- qdp-build: test -->',
  assets: [`Quick-DICOM-Planning-${tag}-mac-arm64.dmg`, `Quick-DICOM-Planning-${tag}-mac-x64.dmg`, `Quick-DICOM-Planning-Setup-${tag}.exe`].map((name) => ({
    name,
    size: 150_000_000,
    browser_download_url: `https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/download/v${tag}/${name}`,
  })),
});
/** this computer's download in it */
const download = (r: ReturnType<typeof newRelease>) => r.assets[process.platform !== 'darwin' ? 2 : process.arch === 'arm64' ? 0 : 1].browser_download_url;

const env = (data: string) => {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_OPTIONS') e[k] = v;
  return { ...e, QDP_RELEASES_URL: releasesUrl, QDP_USER_DATA: data, QDP_NO_MAXIMIZE: '1', QDP_TEST_LINKS: join(data, 'links.txt') };
};
const args = (extra: string[] = []) => [DESKTOP, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...extra];
const executable = ELECTRON;
/** Remove a test's data folder (Windows may hold its files a moment after the program closed). */
const cleanUp = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) {
    console.warn('left behind', dir, e);
  }
};

/** A tab's page (the app), not the program's tab bar. */
const isTab = (p: Page) => p.url().startsWith('app://') && !p.url().includes('__tabs');
/** The tabs' pages, and the tab bar's. */
const tabPages = (page: Page) => page.context().pages().filter(isTab);
const tabBar = (page: Page) => page.context().pages().find((p) => p.url().includes('__tabs'))!;

/** The running program: its process, and its window through the DevTools port. */
interface Program {
  proc: ChildProcess;
  browser: Browser;
  page: Page;
  data: string;
  close(): Promise<void>;
}

/**
 * Start the program as Windows does (a plain process start) and connect to its window. (Playwright's
 * Electron launcher hangs on Windows, so the program is driven through its DevTools port.)
 */
async function start(data: string, extra: string[] = []): Promise<Program> {
  const proc = spawn(executable, [...args(extra), '--remote-debugging-port=0'], { env: env(data), stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout!.resume();
  const ws = await new Promise<string>((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`no DevTools port: ${err}`)), 60_000);
    proc.stderr!.on('data', (b: Buffer) => {
      err += b.toString();
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => reject(new Error(`the program exited (${code}): ${err}`)));
  });
  const browser = await connect(ws);
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find(isTab);
  for (let i = 0; !page && i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    page = ctx.pages().find(isTab);
  }
  if (!page) throw new Error('the program opened no window');
  await page.waitForFunction(() => !!(window as unknown as { app?: unknown }).app);
  // the first start on a Mac greets with the trackpad guide: read, OK
  if (process.platform === 'darwin' && (await page.evaluate(() => localStorage.getItem('qdp.trackpadGuideSeen') !== '1'))) {
    const guide = page.locator('.modal', { hasText: 'Using a Mac trackpad' });
    await guide.locator('.modal-ok').click();
    await expect(guide).toBeHidden();
  }
  VERSION = await page.evaluate(async () => (await (window as unknown as { qdpDesktop: { info(): Promise<{ version: string }> } }).qdpDesktop.info()).version);
  const close = async () => {
    const gone = new Promise<void>((r) => (proc.exitCode !== null ? r() : proc.once('exit', () => r())));
    await page!.evaluate(() => (window as unknown as { qdpDesktop: { closeWindow(): Promise<void> } }).qdpDesktop.closeWindow()).catch(() => {});
    await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))]);
    if (proc.exitCode === null) proc.kill();
    await browser.close().catch(() => {});
  };
  return { proc, browser, page, data, close };
}

/**
 * Connect to the program's DevTools port once its window's page is there (connecting while the
 * window is still being made can stall), again if it does.
 */
async function connect(ws: string): Promise<Browser> {
  const port = new URL(ws).port;
  for (let i = 0; i < 120; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json() as Promise<{ url: string }[]>).catch(() => []);
    if (list.some((t) => t.url.startsWith('app://') && !t.url.includes('__tabs'))) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await chromium.connectOverCDP(ws, { timeout: 20_000 });
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

/** ⚙ Settings open (its button toggles it). */
async function openSettings(page: Page) {
  if (!(await page.locator('#pop-settings').isVisible())) await page.click('#btn-settings');
  await expect(page.locator('#pop-settings')).toBeVisible();
}

/** What the program opened in the browser (a test writes the links to a file instead). */
const opened = (data: string) => {
  try {
    return readFileSync(join(data, 'links.txt'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

test('the Windows program: served from inside, its version, new versions announced (not forced), Later, switched off', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease('99.0.1');
    requests = 0;
    let { page, close } = await start(data);
    // the graphics card it draws with, named in Settings
    await openSettings(page);
    await expect(page.locator('#winapp-gpu')).toContainText('Graphics card: ');
    await page.keyboard.press('Escape');
    // the app from inside the program: isolated (threads), no service worker, the bridge there
    expect(await page.evaluate(() => [location.origin, crossOriginIsolated, !!navigator.serviceWorker?.controller, 'qdpDesktop' in window])).toEqual(['app://quickdicom', true, false, true]);
    // a new version: announced in the corner a moment after starting
    const note = () => page.locator('#update-note');
    await expect(note()).toBeVisible();
    await expect(note()).toContainText('A new version is available: 99.0.1');
    await expect(note()).toContainText(`You have ${VERSION}`);
    await expect(note().locator('.un-download')).toHaveText('Download (150 MB)');
    expect(requests).toBe(1);
    // Settings: the program's section (no offline download, no Install app), the dot on its button
    await expect(page.locator('#btn-settings')).toHaveClass(/notice/);
    await openSettings(page);
    await expect(page.locator('#settings-winapp')).toBeVisible();
    await expect(page.locator('#winapp-status')).toContainText(`Version ${VERSION}`);
    await expect(page.locator('#winapp-status')).toContainText('works without a network');
    await expect(page.locator('#winapp-update')).toContainText('Version 99.0.1 is available');
    await expect(page.locator('#settings-offline')).toBeHidden();
    await expect(page.locator('#btn-install')).toBeHidden();
    await page.keyboard.press('Escape');
    // Download: the installer opens in the browser – nothing is installed by the program
    await note().locator('.un-download').click();
    await expect(note()).toBeHidden();
    await expect.poll(() => opened(data)).toEqual([download(newRelease('99.0.1'))]);
    await expect(page.locator('#status')).toContainText('downloading in your browser');
    // What's new: its release page
    await page.evaluate(() => document.getElementById('update-note')!.classList.remove('hidden'));
    await note().locator('.un-notes').click();
    await expect.poll(() => opened(data)).toContain(newRelease('99.0.1').html_url);
    // Later: not shown again for this version (still in Settings, with the dot)
    await note().locator('.un-later').click();
    await expect(note()).toBeHidden();
    await close();
    ({ page, close } = await start(data));
    await expect.poll(() => requests).toBe(2);
    await expect(page.locator('#btn-settings')).toHaveClass(/notice/);
    await expect(note()).toBeHidden();
    // ... but a newer one is announced again
    release = newRelease('99.0.2');
    await openSettings(page);
    await page.click('#btn-winapp-check');
    await expect(note()).toContainText('99.0.2');
    // the same version as installed: up to date
    release = { ...newRelease(VERSION) };
    await openSettings(page);
    await page.click('#btn-winapp-check');
    await expect(page.locator('#winapp-update')).toContainText('This is the latest version');
    await expect(page.locator('#btn-settings')).not.toHaveClass(/notice/);
    await expect(page.locator('#btn-winapp-download')).toBeHidden();
    // switched off: no look-up at the next start
    await page.uncheck('#winapp-auto');
    await close();
    const before = requests;
    ({ page, close } = await start(data));
    await page.waitForTimeout(5000);
    expect(requests).toBe(before);
    await openSettings(page);
    await expect(page.locator('#winapp-update')).toContainText('Not looking for new versions by itself');
    await expect(page.locator('#winapp-auto')).not.toBeChecked();
    // no connection: said so, nothing else happens
    server.close();
    await page.click('#btn-winapp-check');
    await expect(page.locator('#winapp-update')).toContainText('Could not look for a new version: no connection to the update server');
    await new Promise<void>((r) => server.listen(Number(new URL(releasesUrl).port), '127.0.0.1', r));
    await close();
  } finally {
    cleanUp(data);
  }
});

test('the Windows program: a project double-clicked in Explorer opens – at start and in the running program', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease(VERSION);
    let { page, close } = await start(data);
    // the demo, saved as a project (downloaded to a known place)
    await page.click('[data-act="demo"]');
    await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    await page.evaluate(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click('#btn-save-project')]);
    expect(dl.suggestedFilename()).toMatch(/\.qdp$/);
    const file = join(data, 'plan.qdp');
    await dl.saveAs(file);
    expect(readFileSync(file).subarray(0, 2).toString()).toBe('PK');
    await close();
    // started with the project (as Windows does for a double-click)
    ({ page, close } = await start(data, [file]));
    await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    await expect(page.locator('#patient-badge')).not.toBeEmpty();
    // a second double-click while it runs: handed to the running program (no second window)
    // (the volume now open is marked: the project opened again replaces it)
    await page.evaluate(() => (window.app.vol.marked = true));
    const second = spawn(executable, args([file]), { env: env(data), stdio: 'ignore' });
    const code = await new Promise<number | null>((r) => second.on('exit', r));
    expect(code).toBe(0);
    await page.waitForFunction(() => window.app.vol && !window.app.vol.marked, null, { timeout: 60_000 });
    // (the demo's project has no scan of a patient: opened in the same tab)
    expect(tabPages(page).length).toBe(1);
    await close();
  } finally {
    cleanUp(data);
  }
});

/** A made-up scan as DICOM files in a folder, with other files beside it (as exports have). */
async function scanFolder(dir: string, opts: Record<string, unknown> = {}): Promise<string[]> {
  const { makeTestSeries } = (await import(join(DESKTOP, '..', 'scripts', 'make-test-dicom.mjs'))) as {
    makeTestSeries(o: Record<string, unknown>): { name: string; data: Uint8Array }[];
  };
  mkdirSync(dir, { recursive: true });
  const files = makeTestSeries(opts).map((f) => (writeFileSync(join(dir, f.name), f.data), join(dir, f.name)));
  writeFileSync(join(dir, 'Read me.txt'), 'exported by a scanner');
  writeFileSync(join(dir, 'empty.dcm'), '');
  return files;
}

test('the Windows program: a double-clicked DICOM file opens the whole scan of its folder – at start and in the running program', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease(VERSION);
    const first = await scanFolder(join(data, 'Scan one'));
    const second = await scanFolder(join(data, 'Scan two'), { slices: 30, patient: { name: 'Other^Patient', id: 'PAT-0099' }, uid: '1.2.826.0.1.3680043.2.1125.42.2' });
    expect(first.length).toBe(50);
    // started with one slice of the scan (as Windows does for a double-click): all 50 open
    const { page, close } = await start(data, [first[17]]);
    await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    expect(await page.evaluate(() => window.app.vol.nz)).toBe(50);
    // only in the installed program: the Settings option for double-clicking
    await openSettings(page);
    await expect(page.locator('#winapp-dicom-row')).toBeHidden();
    await page.keyboard.press('Escape');

    // while it runs, another scan double-clicked: handed over, in a tab of its own (the first stays open)
    await page.evaluate(() => (window.app.vol.marked = true));
    const run = (file: string) =>
      new Promise<number | null>((r) => spawn(executable, args([file]), { env: env(data), stdio: 'ignore' }).on('exit', r));
    const tall = await page.evaluate(() => innerHeight);
    expect(await run(second[3])).toBe(0);
    await expect.poll(() => tabPages(page).length, { timeout: 30_000 }).toBe(2);
    const page2 = tabPages(page).find((p) => p !== page)!;
    await page2.waitForFunction(() => !!window.app?.vol, null, { timeout: 60_000 });
    expect(await page2.evaluate(() => window.app.vol.nz)).toBe(30);
    expect(await page.evaluate(() => [window.app.vol.nz, !!window.app.vol.marked])).toEqual([50, true]);
    // the tab bar: two tabs (patients' names), the new one shown; the first is hidden, not closed
    // (a hidden tab's page is hidden – not seen here: the DevTools connection keeps pages "visible")
    const bar = tabBar(page);
    await expect(bar.locator('.tab')).toHaveCount(2);
    await expect(bar.locator('.tab').nth(0)).toContainText('Loader');
    await expect(bar.locator('.tab.on')).toContainText('Patient');
    expect(await page2.evaluate(() => innerHeight)).toBeLessThan(tall); // (room for the bar)
    // its tab clicked: back to the first, instantly (its scan still there)
    // (the shortcuts – Ctrl+Tab, Ctrl+T, Ctrl+W – are taken by the program from the keyboard itself,
    // which keys sent through DevTools do not reach)
    await bar.locator('.tab').nth(0).click();
    await expect(bar.locator('.tab.on')).toContainText('Loader');
    expect(await page.evaluate(() => [window.app.vol.nz, !!window.app.vol.marked])).toEqual([50, true]);
    // a click on a tab shows it
    await bar.locator('.tab').nth(1).click();
    await expect(bar.locator('.tab.on')).toContainText('Patient');

    // the file Windows' "open with" window is shown for opens nothing
    mkdirSync(join(data, 'example'), { recursive: true });
    writeFileSync(join(data, 'example', 'example.dcm'), Buffer.from([0]));
    expect(await run(join(data, 'example', 'example.dcm'))).toBe(0);
    await page.waitForTimeout(1500);
    expect(tabPages(page).length).toBe(2);

    // both double-clicked scans are under Recent (by their folders)
    await expect(page2.locator('#open-recent .recent-item')).toHaveCount(2);
    await expect(page2.locator('#open-recent .recent-item').nth(0)).toContainText('Patient');
    await expect(page2.locator('#open-recent .recent-item').nth(0)).toContainText('folder');

    // the tab closed with its ×: one tab left, the bar gone
    await bar.locator('.tab').nth(1).locator('.x').click();
    await expect.poll(() => tabPages(page).length).toBe(1);
    await expect.poll(() => page.evaluate(() => innerHeight)).toBe(tall);
    // a new tab (Open ▾ → New tab) with the start screen – its Recent opens the other scan again, through the program
    await page.click('#btn-open-menu');
    await page.click('#btn-new-tab');
    await expect.poll(() => tabPages(page).length).toBe(2);
    const page3 = tabPages(page).find((p) => p !== page)!;
    await page3.waitForFunction(() => !!window.app, null, { timeout: 60_000 });
    await expect(page3.locator('#start-recent li')).toHaveCount(2);
    await page3.locator('#start-recent li', { hasText: 'Patient' }).click();
    await page3.waitForFunction(() => window.app.vol?.nz === 30, null, { timeout: 60_000 });
    await close();

    // started again: Recent still has them, and opens them
    const again = await start(data);
    await expect(again.page.locator('#start-recent li')).toHaveCount(2);
    await again.page.locator('#start-recent li', { hasText: 'Loader' }).click();
    await again.page.waitForFunction(() => window.app.vol?.nz === 50, null, { timeout: 60_000 });
    await again.close();
  } finally {
    cleanUp(data);
  }
});

/** The program's process has ended (within `ms`). */
const exited = (proc: ChildProcess, ms = 20_000) =>
  new Promise<boolean>((r) => {
    if (proc.exitCode !== null) return r(true);
    const t = setTimeout(() => r(false), ms);
    proc.once('exit', () => (clearTimeout(t), r(true)));
  });

test('the Windows program: an implant library imports and stays, closing asks to save, a project is saved to its own file', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease(VERSION);
    const { makeTestImplantLibrary } = (await import(join(DESKTOP, '..', 'scripts', 'make-test-implant-library.mjs'))) as {
      makeTestImplantLibrary(o?: Record<string, unknown>): Uint8Array;
    };
    const libFile = join(data, 'testco-implant-library-v1.qdplib');
    writeFileSync(libFile, makeTestImplantLibrary({ library: 1 }));
    const scan = await scanFolder(join(data, 'Scan'));

    // the library: imported (the browser's cache storage takes no app:// keys – they are made https)
    let p = await start(data, [scan[0]]);
    await p.page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    await p.page.setInputFiles('#lib-input', libFile);
    await expect(p.page.locator('#lib-status')).toContainText('Version 1 · imported', { timeout: 30_000 });

    // closing with unsaved changes: the app's own question (the window stays until it is answered)
    await p.page.evaluate(() => window.app.markUnsaved());
    expect(await p.page.evaluate(() => window.app.unsaved)).toBe(true);
    // (the page's "leave?" check is reported to DevTools as a dialog that the program never shows)
    const ignoreUnload = (page: Page) => page.on('dialog', (d) => void d.dismiss().catch(() => {}));
    ignoreUnload(p.page);
    await p.page.evaluate(() => window.close());
    const ask = p.page.locator('.modal.ask-save');
    await expect(ask.locator('h2')).toHaveText('Save the plan before closing?');
    await ask.locator('.as-cancel').click();
    await expect(ask).toBeHidden();
    expect(await exited(p.proc, 1500)).toBe(false);
    // … Don't save: it closes
    await p.page.evaluate(() => window.close());
    await ask.locator('.as-discard').click().catch(() => {}); // (the tab, and with it the program, closes)
    expect(await exited(p.proc)).toBe(true);
    await p.browser.close().catch(() => {});

    // started again: the library is still there
    p = await start(data, [scan[0]]);
    await p.page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    await expect(p.page.locator('#lib-status')).toContainText('Version 1 · imported');
    // the plan saved as a project (a download here: the browser's save dialog cannot be answered by a test)
    await p.page.evaluate(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
    const [dl] = await Promise.all([p.page.waitForEvent('download', { timeout: 60_000 }), p.page.click('#btn-save-project')]);
    const project = join(data, 'plan.qdp');
    await dl.saveAs(project);
    await p.close();

    // the project opened from its file (as a double-click does): Save writes to that file again
    p = await start(data, [project]);
    ignoreUnload(p.page);
    await p.page.waitForFunction(() => !!window.app.vol && !!window.app.projectPath, null, { timeout: 60_000 });
    expect(await p.page.evaluate(() => window.app.projectPath)).toBe(project);
    const before = statSync(project).mtimeMs;
    await p.page.evaluate(() => window.app.markUnsaved());
    let downloads = 0;
    p.page.on('download', () => downloads++);
    await p.page.click('#btn-save-project');
    await expect(p.page.locator('#status-msg')).toContainText('Project saved to plan.qdp');
    expect(statSync(project).mtimeMs).toBeGreaterThan(before);
    expect(await p.page.evaluate(() => window.app.unsaved)).toBe(false);
    // closing with changes, answered Save: saved to its file, then it closes
    const saved = statSync(project).mtimeMs;
    await p.page.evaluate(() => window.app.markUnsaved());
    await p.page.evaluate(() => window.close());
    await p.page.locator('.modal.ask-save .as-save').click().catch(() => {});
    expect(await exited(p.proc, 60_000)).toBe(true);
    expect(statSync(project).mtimeMs).toBeGreaterThan(saved);
    expect(downloads).toBe(0);
    expect(readFileSync(project).subarray(0, 2).toString()).toBe('PK');
    await p.browser.close().catch(() => {});
  } finally {
    cleanUp(data);
  }
});

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app: any;
  }
}

test('the Windows program: tabs – one with changes asks before it closes, and closing the window asks there', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease(VERSION);
    const scan = await scanFolder(join(data, 'Scan'));
    const p = await start(data, [scan[0]]);
    await p.page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    // (the page's "leave?" check is reported to DevTools as a dialog that the program never shows)
    p.page.on('dialog', (d) => void d.dismiss().catch(() => {}));
    await p.page.evaluate(() => window.app.markUnsaved());
    // a second tab, a third: the bar shows them, the first with its dot (changes not saved)
    for (const n of [2, 3]) {
      await p.page.click('#btn-open-menu');
      await p.page.click('#btn-new-tab');
      await expect.poll(() => tabPages(p.page).length).toBe(n);
      await tabBar(p.page).locator('.tab').nth(0).click();
    }
    const bar = tabBar(p.page);
    await expect(bar.locator('.tab')).toHaveCount(3);
    await expect(bar.locator('.tab').nth(0).locator('.dot')).toHaveCount(1);
    await expect(bar.locator('.tab').nth(1).locator('.dot')).toHaveCount(0);
    // a tab without changes closes at once (its ×)
    await bar.locator('.tab').nth(2).locator('.x').click();
    await expect.poll(() => tabPages(p.page).length).toBe(2);
    // the tab with changes: its question; Cancel keeps it
    await bar.locator('.tab').nth(1).click();
    await bar.locator('.tab').nth(0).locator('.x').click();
    const ask = p.page.locator('.modal.ask-save');
    await expect(ask.locator('h2')).toHaveText('Save the plan before closing?');
    await expect(bar.locator('.tab.on')).toContainText('Loader'); // (shown to be asked)
    await ask.locator('.as-cancel').click();
    expect(tabPages(p.page).length).toBe(2);
    // the window's ×: the tab with changes asks; Cancel – nothing closes, not even the other tab
    const other = tabPages(p.page).find((x) => x !== p.page)!;
    await other.evaluate(() => (window as unknown as { qdpDesktop: { closeWindow(): Promise<void> } }).qdpDesktop.closeWindow());
    await expect(ask.locator('h2')).toHaveText('Save the plan before closing?');
    await ask.locator('.as-cancel').click();
    await p.page.waitForTimeout(500);
    expect(tabPages(p.page).length).toBe(2);
    expect(p.proc.exitCode).toBe(null);
    // … again, Don't save: that tab closes, then the others, and the program ends
    await other.evaluate(() => (window as unknown as { qdpDesktop: { closeWindow(): Promise<void> } }).qdpDesktop.closeWindow());
    await ask.locator('.as-discard').click().catch(() => {});
    expect(await exited(p.proc)).toBe(true);
    await p.browser.close().catch(() => {});
  } finally {
    cleanUp(data);
  }
});
