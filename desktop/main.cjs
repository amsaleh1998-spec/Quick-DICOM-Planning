// Quick DICOM Planning for Windows: the web app in its own program (Electron).
//
// - Everything is inside the program (the app, its on-demand parts and the AI model): it never needs
//   the network to start or to work. It is served from app://quickdicom with the headers the web
//   version's service worker adds (cross-origin isolation: threads for the AI and the panoramic).
// - Its own program, so Windows gives it a graphics card of its own: it asks for the high-performance
//   one, and the installer sets it to High performance in Windows' graphics settings.
// - Looks for a new version when it starts (and twice a day while it runs) – only to tell the user;
//   they download and install it themselves when they want to. Switched off in Settings.

const { app, BrowserWindow, Menu, ipcMain, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SCHEME = 'app';
const HOST = 'quickdicom';
const ORIGIN = `${SCHEME}://${HOST}`;
/** the built web app (copied here by `npm run stage`) */
const ROOT = path.join(__dirname, 'app');
/** where new versions are published (a test may point this at its own server) */
const RELEASES = process.env.QDP_RELEASES_URL || 'https://api.github.com/repos/amsaleh1998-spec/quick-dicom-planning/releases/latest';
const RELEASES_PAGE = 'https://github.com/amsaleh1998-spec/quick-dicom-planning/releases';

/**
 * The fast graphics card (NVIDIA / AMD rather than the Intel one on laptops with two), by itself:
 * Windows' own per-program setting (Settings → System → Display → Graphics) set to High performance
 * for this program – here, before its graphics process starts, so it holds from the first start; the
 * installer sets it too. A choice already made there (by the user, in Windows) is kept.
 */
function preferFastGpu() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const { execFileSync } = require('node:child_process');
  const KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences';
  try {
    const out = execFileSync('reg', ['query', KEY, '/v', process.execPath], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (/GpuPreference=/i.test(out)) return;
  } catch {
    /* not set yet */
  }
  try {
    execFileSync('reg', ['add', KEY, '/v', process.execPath, '/t', 'REG_SZ', '/d', 'GpuPreference=2;', '/f'], { windowsHide: true, stdio: 'ignore' });
  } catch (e) {
    console.warn('Could not set the graphics preference', e);
  }
}
preferFastGpu();
// and Chromium asked for the high-performance GPU as well
app.commandLine.appendSwitch('force_high_performance_gpu');
// tests: each run with its own data; links written to a file instead of opening the browser
if (process.env.QDP_USER_DATA) app.setPath('userData', process.env.QDP_USER_DATA);
const TEST_LINKS = process.env.QDP_TEST_LINKS;
/** Open a link in the user's browser. */
function openOutside(url) {
  if (TEST_LINKS) return fs.promises.appendFile(TEST_LINKS, url + '\n');
  return shell.openExternal(url);
}

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

/** A file of the app, with the headers the web version's service worker adds. */
async function serve(request) {
  const url = new URL(request.url);
  if (url.host !== HOST) return new Response('Not found', { status: 404 });
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
  let body;
  try {
    body = await fs.promises.readFile(file);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const headers = new Headers({
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-cache',
  });
  return new Response(body, { status: 200, headers });
}

// ---- new versions ----------------------------------------------------------------------

/** "1.2.3" → [1, 2, 3] (a leading v and anything after a dash ignored). */
const parts = (v) =>
  String(v)
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/**
 * Ask whether a newer version has been published. Nothing is downloaded or installed: the answer
 * says which version is there and where to get it.
 */
async function checkForUpdate() {
  const current = app.getVersion();
  try {
    const r = await net.fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QuickDICOMPlanning-Desktop' } });
    if (!r.ok) return { ok: false, current, error: `the update server answered ${r.status}` };
    const rel = await r.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    const exe = (rel.assets || []).find((a) => /\.exe$/i.test(a.name));
    const notes = String(rel.body || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim()
      .slice(0, 600);
    return {
      ok: true,
      current,
      latest,
      available: !!latest && newer(latest, current),
      published: rel.published_at || null,
      notes,
      page: typeof rel.html_url === 'string' ? rel.html_url : RELEASES_PAGE,
      download: exe ? exe.browser_download_url : null,
      size: exe ? exe.size : null,
    };
  } catch (e) {
    return { ok: false, current, error: 'no connection to the update server' };
  }
}

/** Only these are opened in the user's browser from the app (anything else is refused). */
function openable(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'mailto:' || x.protocol === 'qdp-ai:';
  } catch {
    return false;
  }
}

// ---- the window --------------------------------------------------------------------------

/** Files handed over on the command line (a double-clicked .qdp project). */
const filesIn = (argv) => argv.slice(1).filter((a) => !a.startsWith('-') && /\.(qdp|zip)$/i.test(a) && fs.existsSync(a));
let win = null;
let pending = filesIn(process.argv);

function sendFiles(list) {
  if (!win || !list.length) return;
  const files = [];
  for (const f of list) {
    try {
      files.push({ name: path.basename(f), data: fs.readFileSync(f) });
    } catch (e) {
      console.warn('cannot read', f, e);
    }
  }
  if (files.length) win.webContents.send('qdp:open-files', files);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#111113',
    title: 'Quick DICOM Planning',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => {
    if (!process.env.QDP_NO_MAXIMIZE) win.maximize();
    win.show();
  });
  win.webContents.on('did-finish-load', () => {
    sendFiles(pending);
    pending = [];
  });
  // links to other places open in the user's browser; the app itself never leaves app://
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN + '/')) return { action: 'allow' };
    if (openable(url)) void openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN + '/')) return;
    e.preventDefault();
    if (openable(url)) void openOutside(url);
  });
  win.on('closed', () => (win = null));
  void win.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    sendFiles(filesIn(argv));
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle(SCHEME, serve);
    // nothing fetched behind the user's back (Chromium would download spell-check dictionaries)
    session.defaultSession.setSpellCheckerEnabled(false);
    session.defaultSession.setSpellCheckerLanguages([]);
    // the SpaceMouse (WebHID): the browser would ask which device – here the first 3Dconnexion one
    session.defaultSession.on('select-hid-device', (event, details, callback) => {
      event.preventDefault();
      const d = details.deviceList.find((x) => x.vendorId === 0x256f || x.vendorId === 0x046d) || details.deviceList[0];
      callback(d ? d.deviceId : '');
    });
    const ours = (origin) => typeof origin === 'string' && origin.startsWith(ORIGIN);
    session.defaultSession.setPermissionCheckHandler((_wc, _permission, origin) => ours(origin));
    session.defaultSession.setDevicePermissionHandler((d) => ours(d.origin));
    session.defaultSession.setPermissionRequestHandler((wc, _permission, callback) => callback(ours(wc.getURL())));

    ipcMain.handle('qdp:info', () => ({ version: app.getVersion(), releases: RELEASES_PAGE, platform: process.platform }));
    ipcMain.handle('qdp:check-update', () => checkForUpdate());
    ipcMain.handle('qdp:open-external', (_e, url) => {
      // only a release download or page of this app
      if (typeof url === 'string' && /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(url)) return openOutside(url);
      throw new Error('not allowed');
    });
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
