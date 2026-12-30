// Quick DICOM Planning for Windows and Mac: the web app in its own program (Electron).
//
// - Everything is inside the program (the app, its on-demand parts and the AI model): it never needs
//   the network to start or to work. It is served from app://quickdicom with the headers the web
//   version's service worker adds (cross-origin isolation: threads for the AI and the panoramic).
// - Its own program, so Windows gives it a graphics card of its own: it asks for the high-performance
//   one, and the installer sets it to High performance in Windows' graphics settings.
// - Looks for a new version when it starts (and twice a day while it runs) – only to tell the user;
//   they download and install it themselves when they want to. Switched off in Settings.
// - Several scans and projects open at once, each in a tab of its own (its own page: switching is
//   instant, nothing is closed); the tab bar shows once there are two.

const { app, BaseWindow, Menu, WebContentsView, dialog, ipcMain, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const mac = require('./mac.cjs');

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
  // the tab bar (part of the program, not of the web app)
  if (rel === '__tabs.html') return new Response(fs.readFileSync(path.join(__dirname, 'tabs.html')), { status: 200, headers: { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache' } });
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
/** (each tab's page asks when it starts: one look-up answers the tabs opened within a minute) */
let lastCheck = null;
function checkForUpdate(by) {
  // (a tab asking again – Check now – is answered afresh)
  if (lastCheck && Date.now() - lastCheck.at < 60_000 && !lastCheck.by.has(by)) {
    lastCheck.by.add(by);
    return lastCheck.answer;
  }
  const answer = lookUpUpdate();
  lastCheck = { at: Date.now(), answer, by: new Set([by]) };
  return answer;
}
/** this computer's download in a release: the Windows installer, or the disk image for this Mac's processor */
const INSTALLER = !mac.IS_MAC ? /\.exe$/i : process.arch === 'arm64' || app.runningUnderARM64Translation ? /-mac-arm64\.dmg$/i : /-mac-x64\.dmg$/i;
async function lookUpUpdate() {
  const current = app.getVersion();
  try {
    const r = await net.fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QuickDICOMPlanning-Desktop' } });
    if (!r.ok) return { ok: false, current, error: `the update server answered ${r.status}` };
    const rel = await r.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    const exe = (rel.assets || []).find((a) => INSTALLER.test(a.name));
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
/** the file types (the web version's helper uses the same) */
const DICOM_EXTS = ['.dcm', '.dicom', '.dic', '.ima'];
const CAN_REGISTER = process.platform === 'win32' && (app.isPackaged || !!process.env.QDP_REGISTER_UNPACKED);

/**
 * Run a PowerShell script (the registry read and written through .NET: no text output of reg.exe to
 * parse, which Windows words in the user's language) and return what it prints.
 */
function ps(script) {
  const { execFile } = require('node:child_process');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 20 },
      (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(String(out).trim())),
    ),
  );
}
/** a PowerShell string literal */
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
const openCommand = () => `"${process.execPath}" "%1"`;

const PS_HELPERS = `
$ErrorActionPreference = 'Stop'
$hk = [Microsoft.Win32.Registry]::CurrentUser
$lm = [Microsoft.Win32.Registry]::LocalMachine
function V($root, $path, $name) {
  $k = $root.OpenSubKey($path)
  if (-not $k) { return $null }
  try { $v = $k.GetValue($name) } finally { $k.Close() }
  if ($null -eq $v -or "$v" -eq '') { return $null }
  return [string]$v
}
function Notify() {
  try {
    Add-Type -Namespace QDP -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, int f, IntPtr a, IntPtr b);'
    [QDP.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
  } catch { }
}
$ProgId = ${psq(PROGID)}
$Exts = @(${DICOM_EXTS.map(psq).join(', ')})
`;

/** Whether DICOM files open here: set up at all, and whether Windows uses it for .dcm (or another program). */
async function dicomStatus() {
  if (mac.IS_MAC) return mac.dicomStatus(exampleDir());
  if (!CAN_REGISTER) return { supported: false };
  const raw = await ps(
    PS_HELPERS +
      `
$cmd = V $hk "Software\\Classes\\$ProgId\\shell\\open\\command" ''
$choice = V $hk 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.dcm\\UserChoice' 'ProgId'
$user = V $hk 'Software\\Classes\\.dcm' ''
$machine = V $lm 'Software\\Classes\\.dcm' ''
$current = if ($choice) { $choice } elseif ($user) { $user } else { $machine }
$name = $null
if ($current -and $current -ne $ProgId) {
  foreach ($r in @($hk, $lm)) {
    if (-not $name) { $name = V $r "Software\\Classes\\$current\\Application" 'ApplicationName' }
  }
  if ($name -and $name.StartsWith('@')) { $name = $null }
  if (-not $name -and $current -match '^Applications\\\\(.+)$') { $name = $Matches[1] }
  foreach ($r in @($hk, $lm)) {
    if (-not $name) { $name = V $r "Software\\Classes\\$current" '' }
  }
  if (-not $name) { $name = $current }
}
@{ cmd = $cmd; choice = $choice; user = $user; machine = $machine; current = $current; other = $name } | ConvertTo-Json -Compress
`,
  );
  const r = JSON.parse(raw || '{}');
  const registered = !!r.cmd && String(r.cmd).toLowerCase().includes(process.execPath.toLowerCase());
  return {
    supported: true,
    registered,
    isDefault: registered && r.current === PROGID,
    /** set up for a program in another place (moved or reinstalled elsewhere) */
    stale: !!r.cmd && !registered,
    other: r.current && r.current !== PROGID ? r.other || r.current : null,
    // (for the tests' report)
    detail: { userChoice: r.choice || null, user: r.user || null, machine: r.machine || null },
  };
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
  await ps(
    PS_HELPERS +
      `
$exe = ${psq(process.execPath)}
$icon = '"' + $exe + '",0'
$k = $hk.CreateSubKey("Software\\Classes\\$ProgId")
$k.SetValue('', 'DICOM image'); $k.SetValue('FriendlyTypeName', 'DICOM image'); $k.Close()
$k = $hk.CreateSubKey("Software\\Classes\\$ProgId\\DefaultIcon"); $k.SetValue('', $icon); $k.Close()
$k = $hk.CreateSubKey("Software\\Classes\\$ProgId\\Application")
$k.SetValue('ApplicationName', 'Quick DICOM Planning'); $k.SetValue('ApplicationIcon', $icon); $k.Close()
$k = $hk.CreateSubKey("Software\\Classes\\$ProgId\\shell\\open"); $k.SetValue('FriendlyAppName', 'Quick DICOM Planning'); $k.Close()
$k = $hk.CreateSubKey("Software\\Classes\\$ProgId\\shell\\open\\command"); $k.SetValue('', ${psq(openCommand())}); $k.Close()
foreach ($e in $Exts) {
  $k = $hk.CreateSubKey("Software\\Classes\\$e")
  # the default for this file type when there is none for this user (never replacing another)
  if (-not $k.GetValue('')) { $k.SetValue('', $ProgId) }
  $o = $k.CreateSubKey('OpenWithProgids'); $o.SetValue($ProgId, ''); $o.Close()
  $k.Close()
}
Notify
`,
  );
}

/** Set up: registered, and Windows asked to use it for .dcm when it does not yet. */
async function dicomOn() {
  if (mac.IS_MAC) return mac.dicomOn(exampleDir());
  await register();
  const st = await dicomStatus();
  if (st.supported && !st.isDefault) askWindows();
  return { ...st, asked: st.supported && !st.isDefault };
}

async function dicomOff() {
  if (mac.IS_MAC) return mac.dicomOff(exampleDir());
  await ps(
    PS_HELPERS +
      `
$hk.DeleteSubKeyTree("Software\\Classes\\$ProgId", $false)
foreach ($e in $Exts) {
  $k = $hk.OpenSubKey("Software\\Classes\\$e", $true)
  if (-not $k) { continue }
  $o = $k.OpenSubKey('OpenWithProgids', $true)
  if ($o) { $o.DeleteValue($ProgId, $false); $o.Close() }
  if ($k.GetValue('') -eq $ProgId) { $k.DeleteValue('', $false) }
  $k.Close()
}
Notify
`,
  );
  return dicomStatus();
}

/** Installed somewhere else since it was set up (or updated): the command follows the program. */
async function dicomRefresh() {
  if (!CAN_REGISTER) return;
  const st = await dicomStatus().catch(() => null);
  if (st?.stale) await register().catch(() => {});
}

// ---- the window --------------------------------------------------------------------------

/** A double-clicked DICOM file opens with the rest of its folder (the whole scan). */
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
/** files handed to a page, read by it from app://quickdicom/__open/<token>/<i> (the last few openings) */
const handed = new Map();

// ---- what was opened by path (double-click, Recent): listed under Recent, opened again from there ----

/** the paths the program opened (a scan's folder, a project): only these may be opened again by the page */
let opened = null;
const openedFile = () => path.join(app.getPath('userData'), 'opened.json');
function openedList() {
  if (!opened) {
    try {
      opened = JSON.parse(fs.readFileSync(openedFile(), 'utf8')).filter((x) => typeof x === 'string');
    } catch {
      opened = [];
    }
  }
  return opened;
}
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function noteOpened(p) {
  const list = [p, ...openedList().filter((x) => !samePath(x, p))].slice(0, 50);
  opened = list;
  try {
    fs.writeFileSync(openedFile(), JSON.stringify(list));
  } catch (e) {
    console.warn('cannot remember', p, e);
  }
}

/** A folder's first file that may be DICOM (to open the folder's scan again). */
function firstIn(dir) {
  try {
    for (const n of fs.readdirSync(dir).sort()) {
      if (NOT_DICOM.test(n) || n.startsWith('._')) continue;
      const p = path.join(dir, n);
      if (isFile(p) && fs.statSync(p).size) return p;
    }
  } catch {
    /* gone */
  }
  return null;
}

/** The message for the page: the files to read, what they are, and where they come from. */
function handOver(list) {
  // one thing at a time: the first file says what (a project, or a scan with its folder)
  const { paths, folder } = toOpen(list[0]);
  const token = require('node:crypto').randomUUID();
  handed.set(token, paths);
  while (handed.size > 8) handed.delete(handed.keys().next().value);
  const files = [];
  paths.forEach((p, i) => {
    try {
      files.push({ name: path.basename(p), size: fs.statSync(p).size, url: `${ORIGIN}/__open/${token}/${i}` });
    } catch (e) {
      console.warn('cannot read', p, e);
    }
  });
  // a project: its path, so Save writes to it again
  const project = !folder && /\.qdp$/i.test(paths[0]) ? paths[0] : null;
  if (project) writable.add(project);
  // listed under Recent by this path (a scan by its folder)
  const library = /\.qdplib$/i.test(paths[0]);
  const source = library ? null : folder || paths[0];
  if (source) noteOpened(source);
  const kind = project || /\.zip$/i.test(paths[0]) ? 'project' : folder ? 'folder' : 'files';
  return { files, folder: folder ? path.basename(folder) : null, clicked: path.basename(list[0]), path: project, source, kind };
}

/** Open a Recent entry the program listed (its path) again: the message, or null when it is gone. */
function reopen(p) {
  if (typeof p !== 'string' || !openedList().some((x) => samePath(x, p))) throw new Error('not allowed');
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return null;
  }
  const file = st.isDirectory() ? firstIn(p) : st.isFile() ? p : null;
  return file ? handOver([file]) : null;
}

// ---- the window and its tabs ----------------------------------------------------------------

/** the tab bar's height (shown once there are two tabs) */
const BAR_H = 34;
/** the tab bar (a small page of the program) */
let bar = null;
/** { id, view, title, unsaved, scan, loaded, pending, closeAnyway } */
const tabs = [];
let active = null;
let tabIds = 0;
/** closing the window: the tabs are closed one after the other (each with changes asks first) */
let closingAll = false;
let shown = false;

const tabOf = (wc) => tabs.find((t) => t.view.webContents === wc);
const label = (title) => {
  const t = String(title || '').replace(/\s*–\s*Quick DICOM Planning$/, '').trim();
  return !t || t === 'Quick DICOM Planning' ? 'New tab' : t;
};

function layout() {
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize();
  const withBar = tabs.length > 1;
  bar.setVisible(withBar);
  bar.setBounds({ x: 0, y: 0, width, height: BAR_H });
  const top = withBar ? BAR_H : 0;
  // every tab the same size (switching does not lay the page out again); only the active one in the
  // window (the others are hidden pages: they draw nothing meanwhile)
  for (const t of tabs) {
    t.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    const on = t === active;
    if (on !== t.attached) {
      if (on) win.contentView.addChildView(t.view);
      else win.contentView.removeChildView(t.view);
      t.attached = on;
    }
  }
}

function renderBar() {
  if (!bar || bar.webContents.isDestroyed()) return;
  bar.webContents.send('qdp:tabs', {
    tabs: tabs.map((t) => ({ id: t.id, title: label(t.title), unsaved: !!t.unsaved })),
    active: active?.id ?? null,
  });
  if (win && !win.isDestroyed()) win.setTitle(active?.title || 'Quick DICOM Planning');
}

function activate(t) {
  if (!t || !tabs.includes(t)) return;
  active = t;
  layout();
  renderBar();
  t.view.webContents.focus();
}

/** A new tab with the app (and the files to open in it, once it has loaded). */
function newTab(files = []) {
  const view = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  view.setBackgroundColor('#111113');
  const t = { id: ++tabIds, view, title: 'Quick DICOM Planning', unsaved: false, scan: false, loaded: false, pending: files, closeAnyway: false, attached: false };
  tabs.push(t);
  const wc = view.webContents;
  wc.on('did-finish-load', () => {
    t.loaded = true;
    if (!shown) {
      shown = true;
      if (!process.env.QDP_NO_MAXIMIZE) win.maximize();
      win.show();
      wc.focus();
    }
    if (t.pending.length) sendFilesTo(t, t.pending);
    t.pending = [];
  });
  wc.on('page-title-updated', (_e, title) => {
    t.title = title;
    renderBar();
  });
  // links to other places open in the user's browser; the app itself never leaves app://
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN + '/')) return { action: 'allow' };
    if (openable(url)) void openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN + '/')) return;
    e.preventDefault();
    if (openable(url)) void openOutside(url);
  });
  // closing with unsaved changes: the page's "leave?" question is not shown by Electron (the close is
  // only cancelled) – the page asks its own question instead (Save / Don't save / Cancel) and closes
  // the tab itself when it may
  wc.on('will-prevent-unload', (e) => {
    if (t.closeAnyway) return e.preventDefault(); // (asked and answered already: close)
    activate(t);
    wc.send('qdp:close-requested');
  });
  wc.on('before-input-event', (e, input) => onKey(e, input));
  wc.on('destroyed', () => removeTab(t));
  void wc.loadURL(`${ORIGIN}/index.html`);
  activate(t);
  return t;
}

function removeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (win && !win.isDestroyed() && t.attached) win.contentView.removeChildView(t.view);
  if (!tabs.length) {
    if (win && !win.isDestroyed()) win.destroy();
    return;
  }
  if (active === t) activate(tabs[Math.min(i, tabs.length - 1)]);
  else (layout(), renderBar());
  if (closingAll) void closeNext();
}

/** Close a tab – one with changes not saved asks first (the page's question). */
function closeTab(t) {
  if (!t || t.view.webContents.isDestroyed()) return;
  t.view.webContents.close({ waitForBeforeUnload: !t.closeAnyway });
}

/** Closing the window: tabs without changes close; each tab with changes asks, in turn. */
async function closeNext() {
  for (const t of [...tabs]) {
    let st = null;
    try {
      st = await t.view.webContents.executeJavaScript('window.qdpTabState ? window.qdpTabState() : null', true);
    } catch {
      /* not loaded */
    }
    if (st?.unsaved) {
      activate(t);
      t.view.webContents.send('qdp:close-requested'); // answered: the tab closes (and this goes on)
      return;
    }
  }
  closingAll = false;
  for (const t of [...tabs]) {
    t.closeAnyway = true;
    if (!t.view.webContents.isDestroyed()) t.view.webContents.close();
  }
}

function onKey(e, input) {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
  const k = input.key.toLowerCase();
  const i = tabs.indexOf(active);
  let to = null;
  if (k === 't' && !input.shift) {
    newTab();
  } else if (k === 'w' && !input.shift) {
    closeTab(active);
  } else if (k === 'tab' || k === 'pagedown' || k === 'pageup') {
    if (tabs.length < 2) return;
    const back = k === 'pageup' || (k === 'tab' && input.shift);
    to = tabs[(i + (back ? -1 : 1) + tabs.length) % tabs.length];
  } else if (/^[1-9]$/.test(k) && !input.shift && tabs.length > 1) {
    to = k === '9' ? tabs[tabs.length - 1] : tabs[Number(k) - 1];
    if (!to) return e.preventDefault();
  } else return;
  e.preventDefault();
  if (to) activate(to);
}

/** Hand files to a tab (once it has loaded). */
function sendFilesTo(t, list) {
  if (!list.length) return;
  if (!t.loaded) return void (t.pending = list);
  const msg = handOver(list);
  if (msg.files.length) t.view.webContents.send('qdp:open-files', msg);
}

/**
 * Files opened with the program (double-click in Explorer): a scan or project opens in a tab of its
 * own when the shown one already has a scan or changes; an implant library is imported in the shown one.
 */
async function openFiles(list) {
  if (!list.length) return;
  let t = active;
  if (t && t.loaded && !/\.qdplib$/i.test(list[0])) {
    let st = null;
    try {
      st = await t.view.webContents.executeJavaScript('window.qdpTabState ? window.qdpTabState() : null', true);
    } catch {
      /* not answering */
    }
    if (!st || st.scan || st.unsaved || st.busy) t = null;
  }
  if (!t) return void newTab(list);
  sendFilesTo(t, list);
  activate(t);
}

// ---- saving a project by its path (one the program handed over, or chosen in its save dialog) ----

/** the only files the page may write: projects it was handed or that were chosen in the save dialog */
const writable = new Set();
/** saves under way: id → { target, temp, fd } */
const saving = new Map();
let saveIds = 0;

async function saveBegin(target) {
  if (typeof target !== 'string' || !writable.has(target)) throw new Error('not allowed');
  // written next to it first, then put in its place: a save that fails half-way leaves the old file
  const temp = `${target}.saving`;
  const fh = await fs.promises.open(temp, 'w');
  const id = ++saveIds;
  saving.set(id, { target, temp, fh });
  return id;
}
async function saveChunk(id, data) {
  const s = saving.get(id);
  if (!s) throw new Error('no such save');
  await s.fh.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
}
async function saveEnd(id, ok) {
  const s = saving.get(id);
  if (!s) throw new Error('no such save');
  saving.delete(id);
  await s.fh.close();
  if (!ok) return void (await fs.promises.rm(s.temp, { force: true }));
  await fs.promises.rename(s.temp, s.target);
}
/** The program's own save dialog (opening on the project's file: Save there replaces it). */
async function saveDialog(suggested) {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save project',
    defaultPath: typeof suggested === 'string' ? suggested : undefined,
    filters: [{ name: 'Quick DICOM Planning project', extensions: ['qdp'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const p = /\.qdp$/i.test(r.filePath) ? r.filePath : `${r.filePath}.qdp`;
  writable.add(p);
  return p;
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
  win = new BaseWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#111113',
    title: 'Quick DICOM Planning',
    autoHideMenuBar: true,
  });
  bar = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'tabs-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  bar.setBackgroundColor('#0b0b0d');
  win.contentView.addChildView(bar);
  bar.webContents.on('did-finish-load', renderBar);
  bar.webContents.on('before-input-event', (e, input) => onKey(e, input));
  bar.webContents.on('will-navigate', (e) => e.preventDefault());
  bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void bar.webContents.loadURL(`${ORIGIN}/__tabs.html`);
  win.on('resize', layout);
  win.on('maximize', layout);
  win.on('unmaximize', layout);
  win.on('restore', layout);
  // the window's ×: every tab closes, each one with changes not saved asks first
  win.on('close', (e) => {
    if (!tabs.length) return;
    e.preventDefault();
    if (closingAll) return;
    closingAll = true;
    void closeNext();
  });
  win.on('closed', () => {
    win = null;
    if (bar && !bar.webContents.isDestroyed()) bar.webContents.close();
  });
  newTab(pending);
  pending = [];
}

// Finder hands files over one by one (Windows and Linux: on the command line)
const filesReady = mac.macFiles((list) => {
  // each scan's folder and each project once, in the order they came
  const ex = exampleDir().toLowerCase() + path.sep;
  const seen = new Set();
  const each = list.filter((p) => {
    if (!isFile(p) || path.resolve(p).toLowerCase().startsWith(ex)) return false;
    const { paths, folder } = toOpen(p);
    const key = folder || paths[0];
    return !seen.has(key) && seen.add(key);
  });
  if (win?.isMinimized()) win.restore();
  void (async () => {
    for (const p of each.slice(0, 6)) await openFiles([p]);
  })();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    void openFiles(filesIn(argv));
  });

  app.whenReady().then(() => {
    if (mac.IS_MAC) mac.macMenu({ newTab: () => newTab(), closeTab: () => closeTab(active), releases: RELEASES_PAGE, openOutside });
    else Menu.setApplicationMenu(null);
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
    ipcMain.handle('qdp:check-update', (e) => checkForUpdate(e.sender.id));
    ipcMain.handle('qdp:save-begin', (_e, p) => saveBegin(p));
    ipcMain.handle('qdp:save-chunk', (_e, id, data) => saveChunk(id, data));
    ipcMain.handle('qdp:save-end', (_e, id, ok) => saveEnd(id, ok));
    ipcMain.handle('qdp:save-dialog', (_e, suggested) => saveDialog(suggested));
    // a tab's page: close it now (its question answered), or not (cancelled: the window stays too)
    ipcMain.handle('qdp:close-now', (e) => {
      const t = tabOf(e.sender);
      if (!t) return;
      t.closeAnyway = true;
      closeTab(t);
    });
    ipcMain.handle('qdp:close-cancelled', () => {
      closingAll = false;
    });
    ipcMain.handle('qdp:close-window', () => win?.close());
    ipcMain.on('qdp:tab-state', (e, st) => {
      const t = tabOf(e.sender);
      if (!t || !st) return;
      t.unsaved = !!st.unsaved;
      t.scan = !!st.scan;
      renderBar();
    });
    ipcMain.handle('qdp:new-tab', () => void newTab());
    ipcMain.handle('qdp:reopen', (_e, p) => reopen(p));
    // the tab bar
    ipcMain.on('qdp:tab-activate', (_e, id) => activate(tabs.find((t) => t.id === id)));
    ipcMain.on('qdp:tab-close', (_e, id) => closeTab(tabs.find((t) => t.id === id)));
    ipcMain.on('qdp:tab-new', () => void newTab());
    ipcMain.handle('qdp:dicom-status', () => dicomStatus());
    ipcMain.handle('qdp:dicom-set', (_e, on) => (on ? dicomOn() : dicomOff()));
    ipcMain.handle('qdp:dicom-ask', async () => {
      const st = await dicomStatus();
      if (st.supported && st.registered && !mac.IS_MAC) askWindows();
      return st;
    });
    void dicomRefresh();
    ipcMain.handle('qdp:open-external', (_e, url) => {
      // only a release download or page of this app
      if (typeof url === 'string' && /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(url)) return openOutside(url);
      throw new Error('not allowed');
    });
    createWindow();
    filesReady();
    void mac.offerApplications();
  });
  app.on('window-all-closed', () => app.quit());
}
