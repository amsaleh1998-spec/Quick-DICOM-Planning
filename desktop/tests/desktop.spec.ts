// The Windows program (Electron): the app served from inside it (cross-origin isolated, no service
// worker, no offline download), its version in Settings, new versions looked for at start and only
// announced (Download opens the installer in the browser; Later), the look-up switched off, and a
// project handed over on the command line – at start and to the running program.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DESKTOP = join(__dirname, '..');
const ELECTRON = createRequire(join(DESKTOP, 'package.json'))('electron') as unknown as string;
/** the packaged program (the Windows build tests it); otherwise Electron runs desktop/ */
const EXE = process.env.QDP_EXE;
/** the program's version (read from it: a build sets its own) */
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
  assets: [{ name: `Quick-DICOM-Planning-Setup-${tag}.exe`, size: 150_000_000, browser_download_url: `https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/download/v${tag}/Quick-DICOM-Planning-Setup-${tag}.exe` }],
});

const env = (data: string) => {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_OPTIONS') e[k] = v;
  return { ...e, QDP_RELEASES_URL: releasesUrl, QDP_USER_DATA: data, QDP_NO_MAXIMIZE: '1' };
};
const args = (extra: string[] = []) => [...(EXE ? [] : [DESKTOP]), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...extra];
const executable = EXE ?? ELECTRON;

async function start(data: string, extra: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ executablePath: executable, args: args(extra), env: env(data) });
  VERSION = await app.evaluate(({ app }) => app.getVersion());
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await page.waitForFunction(() => !!(window as unknown as { app?: unknown }).app);
  return { app, page };
}

/** ⚙ Settings open (its button toggles it). */
async function openSettings(page: Page) {
  if (!(await page.locator('#pop-settings').isVisible())) await page.click('#btn-settings');
  await expect(page.locator('#pop-settings')).toBeVisible();
}

/** What the program asked the system to open in the browser. */
const watchOpened = (app: ElectronApplication) =>
  app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { opened: string[] };
    g.opened = [];
    shell.openExternal = async (u: string) => void g.opened.push(u);
  });
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);

test('the Windows program: served from inside, its version, new versions announced (not forced), Later, switched off', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease('99.0.1');
    requests = 0;
    let { app, page } = await start(data);
    // the graphics card it draws with, named in Settings
    await openSettings(page);
    await expect(page.locator('#winapp-gpu')).toContainText('Graphics card: ');
    await page.keyboard.press('Escape');
    // Windows: the program set itself to High performance in Windows' graphics settings
    if (EXE && process.platform === 'win32') {
      const exe = await app.evaluate(() => process.execPath);
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences', '/v', exe], { encoding: 'utf8' });
      expect(out).toContain('GpuPreference=2;');
    }
    await watchOpened(app);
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
    expect(await opened(app)).toEqual([newRelease('99.0.1').assets[0].browser_download_url]);
    await expect(page.locator('#status')).toContainText('downloading in your browser');
    // What's new: its release page
    await page.evaluate(() => document.getElementById('update-note')!.classList.remove('hidden'));
    await note().locator('.un-notes').click();
    await expect.poll(() => opened(app)).toContain(newRelease('99.0.1').html_url);
    // Later: not shown again for this version (still in Settings, with the dot)
    await note().locator('.un-later').click();
    await expect(note()).toBeHidden();
    await app.close();
    ({ app, page } = await start(data));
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
    await app.close();
    const before = requests;
    ({ app, page } = await start(data));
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
    await app.close();
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test('the Windows program: a project double-clicked in Explorer opens – at start and in the running program', async () => {
  const data = mkdtempSync(join(tmpdir(), 'qdp-desktop-'));
  try {
    release = newRelease(VERSION);
    let { app, page } = await start(data);
    // the demo with an implant, saved as a project (downloaded to a known place)
    await page.click('[data-act="demo"]');
    await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    const file = join(data, 'plan.qdp');
    await app.evaluate(({ session }, file) => {
      session.defaultSession.on('will-download', (_e: unknown, item: { setSavePath(p: string): void }) => item.setSavePath(file));
    }, file);
    await page.evaluate(() => ((window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined));
    await page.click('#btn-save-project');
    await expect.poll(() => { try { return readFileSync(file).subarray(0, 2).toString(); } catch { return ''; } }, { timeout: 60_000 }).toBe('PK');
    await app.close();
    // started with the project (as Windows does for a double-click)
    ({ app, page } = await start(data, [file]));
    await page.waitForFunction(() => !!window.app.vol, null, { timeout: 60_000 });
    await expect(page.locator('#patient-badge')).not.toBeEmpty();
    // a second double-click while it runs: handed to the running program (no second window)
    // (the volume now open is marked: the project opened again replaces it)
    await page.evaluate(() => (window.app.vol.marked = true));
    const second = spawn(executable, args([file]), { env: env(data), stdio: 'ignore' });
    const code = await new Promise<number | null>((r) => second.on('exit', r));
    expect(code).toBe(0);
    await page.waitForFunction(() => window.app.vol && !window.app.vol.marked, null, { timeout: 60_000 });
    expect(app.windows().length).toBe(1);
    await app.close();
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app: any;
  }
}
