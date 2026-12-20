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
  if (rel.startsWith('__open/')) return serveHanded(rel);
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

// ---- DICOM files open here with a double-click (Windows; the user's choice in Settings) ---------

const PROGID = 'QuickDICOMPlanning.Dicom';
const CLASSES = 'HKCU\\Software\\Classes';
const CAN_REGISTER = process.platform === 'win32' && (app.isPackaged || !!process.env.QDP_REGISTER_UNPACKED);

function reg(args) {
  const { execFile } = require('node:child_process');
  return new Promise((resolve) =>
    execFile('reg', args, { encoding: 'utf8', windowsHide: true }, (err, out) => resolve(err ? null : String(out))),
  );
}
/** a value from `reg query` output (the default value when name is omitted) */
async function regValue(key, name) {
  const out = await reg(['query', key, ...(name ? ['/v', name] : ['/ve'])]);
  if (!out) return null;
  const m = out.match(/REG_(?:SZ|EXPAND_SZ)\s+(.*)$/m);
  return m ? m[1].trim() : '';
}
const openCommand = () => `"${process.execPath}" "%1"`;

/** Tell Explorer that file types changed (icons, "open with"). */
function notifyShell() {
  const { execFile } = require('node:child_process');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -Namespace QDP -Name Shell -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int e, int f, IntPtr a, IntPtr b);'; [QDP.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)"],
    { windowsHide: true },
    () => {},
  );
}

/** Whether DICOM files open here: set up at all, and whether Windows uses it for .dcm (or another program). */
async function dicomStatus() {
  if (!CAN_REGISTER) return { supported: false };
  const cmd = await regValue(`${CLASSES}\\${PROGID}\\shell\\open\\command`);
  const registered = !!cmd && cmd.toLowerCase().includes(process.execPath.toLowerCase());
  // the user's own choice ("Always use this app") wins over the registered default
  const choice = await regValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.dcm\\UserChoice', 'ProgId');
  const current = choice || (await regValue(`${CLASSES}\\.dcm`)) || (await regValue('HKLM\\Software\\Classes\\.dcm')) || '';
  let other = null;
  if (current && current !== PROGID) {
    other =
      (await regValue(`${CLASSES}\\${current}\\Application`, 'ApplicationName')) ||
      (await regValue(`HKLM\\Software\\Classes\\${current}\\Application`, 'ApplicationName')) ||
      (/^Applications\\/i.test(current) ? current.replace(/^Applications\\/i, '') : null) ||
      (await regValue(`${CLASSES}\\${current}`)) ||
      current;
  }
  return { supported: true, registered, isDefault: registered && current === PROGID, other };
}

/** Windows' own "How do you want to open .dcm files?" window (the choice is the user's to make). */
function askWindows() {
  if (process.env.QDP_NO_OPENAS) return;
  const dir = exampleDir();
  fs.mkdirSync(dir, { recursive: true });
  const ex = path.join(dir, 'example.dcm');
  if (!fs.existsSync(ex)) fs.writeFileSync(ex, Buffer.from([0]));
  require('node:child_process').spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', ex], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

/** Register the program for DICOM files (for this Windows user). */
async function register() {
  const k = `${CLASSES}\\${PROGID}`;
  const icon = `"${process.execPath}",0`;
  for (const a of [
    ['add', k, '/ve', '/d', 'DICOM image', '/f'],
    ['add', k, '/v', 'FriendlyTypeName', '/d', 'DICOM image', '/f'],
    ['add', `${k}\\DefaultIcon`, '/ve', '/d', icon, '/f'],
    ['add', `${k}\\Application`, '/v', 'ApplicationName', '/d', 'Quick DICOM Planning', '/f'],
    ['add', `${k}\\Application`, '/v', 'ApplicationIcon', '/d', icon, '/f'],
    ['add', `${k}\\shell\\open`, '/v', 'FriendlyAppName', '/d', 'Quick DICOM Planning', '/f'],
    ['add', `${k}\\shell\\open\\command`, '/ve', '/d', openCommand(), '/f'],
  ])
    await reg(a);
  for (const e of DICOM_EXTS) {
    await reg(['add', `${CLASSES}\\${e}\\OpenWithProgids`, '/v', PROGID, '/d', '', '/f']);
    // the default for this file type when the user has not chosen one (never replacing another)
    if (!(await regValue(`${CLASSES}\\${e}`))) await reg(['add', `${CLASSES}\\${e}`, '/ve', '/d', PROGID, '/f']);
  }
  notifyShell();
}

/** Set up: registered, and Windows asked to use it for .dcm when it does not yet. */
async function dicomOn() {
  await register();
  const st = await dicomStatus();
  if (st.supported && !st.isDefault) askWindows();
  return { ...st, asked: st.supported && !st.isDefault };
}

async function dicomOff() {
  await reg(['delete', `${CLASSES}\\${PROGID}`, '/f']);
  for (const e of DICOM_EXTS) {
    await reg(['delete', `${CLASSES}\\${e}\\OpenWithProgids`, '/v', PROGID, '/f']);
    if ((await regValue(`${CLASSES}\\${e}`)) === PROGID) await reg(['delete', `${CLASSES}\\${e}`, '/ve', '/f']);
  }
  notifyShell();
  return dicomStatus();
}

/** Installed somewhere else since it was set up (or updated): the command follows the program. */
async function dicomRefresh() {
  if (!CAN_REGISTER) return;
  const cmd = await regValue(`${CLASSES}\\${PROGID}\\shell\\open\\command`);
  if (cmd && cmd !== openCommand()) await register().catch(() => {});
}

// ---- the window --------------------------------------------------------------------------

/** A double-clicked DICOM file opens with the rest of its folder (the whole scan). */
const DICOM_EXTS = ['.dcm', '.dicom', '.dic', '.ima'];
/** never part of a scan (the same list as the web version's Windows helper) */
const NOT_DICOM = /\.(txt|xml|ini|htm|html|pdf|jpg|jpeg|png|bmp|gif|tif|tiff|exe|dll|lnk|zip|rar|7z|db|log|json|csv|inf|bat|cmd|ps1|vbs|url|iso|stl|ply|obj|mp4|avi|doc|docx|xls|xlsx|qdp|qdplib)$/i;
/** a folder much larger than any scan is not read whole (only the clicked file) */
const MAX_FILES = 20000;
const MAX_BYTES = 8 * 1024 ** 3;
/** the empty file Windows' "open with" window is shown for (opening it does nothing) */
const exampleDir = () => path.join(app.getPath('userData'), 'example');

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
/** Files handed over on the command line: a double-clicked project, library or DICOM file. */
function filesIn(argv) {
  const ex = exampleDir().toLowerCase() + path.sep;
  return argv
    .slice(1)
    .filter((a) => a && !a.startsWith('-') && path.resolve(a) !== process.execPath && isFile(a) && !path.resolve(a).toLowerCase().startsWith(ex));
}

/**
 * What to open for a file: a project or library as it is; a DICOM file with all files of its folder
 * that may belong to the scan (the app sorts them into series and patients). `folder` is set when a
 * folder was read.
 */
function toOpen(file) {
  file = path.resolve(file);
  if (/\.(qdp|zip|qdplib)$/i.test(file)) return { paths: [file], folder: null };
  const dir = path.dirname(file);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { paths: [file], folder: null };
  }
  const paths = [];
  let bytes = 0;
  for (const n of names) {
    if (NOT_DICOM.test(n) || n.startsWith('._')) continue;
    const p = path.join(dir, n);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (!st.isFile() || !st.size) continue;
    paths.push(p);
    bytes += st.size;
    if (paths.length > MAX_FILES || bytes > MAX_BYTES) return { paths: [file], folder: null };
  }
  if (!paths.some((p) => p.toLowerCase() === file.toLowerCase())) paths.push(file);
  return paths.length > 1 ? { paths, folder: dir } : { paths: [file], folder: null };
}

let win = null;
let pending = filesIn(process.argv);
/** files handed to the page, read by it from app://quickdicom/__open/<token>/<i> (the last two openings) */
const handed = new Map();

function sendFiles(list) {
  if (!win || !list.length) return;
  // one thing at a time: the first file says what (a project, or a scan with its folder)
  const { paths, folder } = toOpen(list[0]);
  const token = require('node:crypto').randomUUID();
  handed.set(token, paths);
  while (handed.size > 2) handed.delete(handed.keys().next().value);
  const files = [];
  paths.forEach((p, i) => {
    try {
      files.push({ name: path.basename(p), size: fs.statSync(p).size, url: `${ORIGIN}/__open/${token}/${i}` });
    } catch (e) {
      console.warn('cannot read', p, e);
    }
  });
  if (files.length) win.webContents.send('qdp:open-files', { files, folder: folder ? path.basename(folder) : null, clicked: path.basename(list[0]) });
}

/** A handed-over file, streamed to the page. */
function serveHanded(rel) {
  const [, token, i] = rel.split('/');
  const p = handed.get(token)?.[Number(i)];
  if (!p) return new Response('Not found', { status: 404 });
  let size;
  try {
    size = fs.statSync(p).size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const { Readable } = require('node:stream');
  return new Response(Readable.toWeb(fs.createReadStream(p)), {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    },
  });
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
    ipcMain.handle('qdp:dicom-status', () => dicomStatus());
    ipcMain.handle('qdp:dicom-set', (_e, on) => (on ? dicomOn() : dicomOff()));
    ipcMain.handle('qdp:dicom-ask', async () => {
      const st = await dicomStatus();
      if (st.supported && st.registered) askWindows();
      return st;
    });
    void dicomRefresh();
    ipcMain.handle('qdp:open-external', (_e, url) => {
      // only a release download or page of this app
      if (typeof url === 'string' && /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(url)) return openOutside(url);
      throw new Error('not allowed');
    });
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
