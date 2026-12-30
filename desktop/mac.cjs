// What is only needed on a Mac: the menu bar, files opened from Finder, and DICOM files opening here
// with a double-click (the user's choice in Settings – macOS keeps one app per file type).

const { app, dialog, Menu } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const IS_MAC = process.platform === 'darwin';
const BUNDLE_ID = 'app.quickdicom.planning';

/** The menu bar (without one a Mac app has no ⌘C / ⌘V, ⌘Q, ⌘H). The app's own ⌘Z stays its own. */
function macMenu({ newTab, closeTab, releases, openOutside }) {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
      },
      {
        label: 'File',
        submenu: [
          { label: 'New Tab', accelerator: 'Command+T', click: newTab },
          { label: 'Close Tab', accelerator: 'Command+W', click: closeTab },
        ],
      },
      { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
      { role: 'help', submenu: [{ label: 'Versions and what is new', click: () => openOutside(releases) }] },
    ]),
  );
}

/**
 * Files opened from Finder arrive one by one, some before the program is ready: collected for a
 * moment, then handed on together (a whole selection of slices is one scan).
 */
function macFiles(open) {
  let list = [];
  let timer = null;
  let ready = false;
  const flush = () => {
    timer = null;
    const l = list;
    list = [];
    if (l.length) open(l);
  };
  app.on('open-file', (e, p) => {
    e.preventDefault();
    list.push(p);
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  });
  return () => {
    ready = true;
    flush();
  };
}

/** Started from the disk image or the Downloads folder: offered to move it into Applications (once per start). */
async function offerApplications() {
  if (!IS_MAC || !app.isPackaged || process.env.QDP_USER_DATA || app.isInApplicationsFolder()) return;
  if (!/^\/Volumes\/|\/AppTranslocation\/|\/Downloads\//.test(process.execPath)) return;
  const r = await dialog.showMessageBox({
    type: 'question',
    message: 'Move Quick DICOM Planning to the Applications folder?',
    detail: 'It then starts from Launchpad, and scans and projects can open in it with a double-click.',
    buttons: ['Move to Applications', 'Not now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return;
  try {
    app.moveToApplicationsFolder(); // (starts again from there)
  } catch (e) {
    dialog.showErrorBox('Could not move it', `Drag Quick DICOM Planning into the Applications folder in Finder.\n\n${e.message}`);
  }
}

// ---- DICOM files open here with a double-click -------------------------------------------------

/** (in the disk image macOS runs a copy from a passing place: nothing to register there) */
const canRegister = () => IS_MAC && app.isPackaged && !/^\/Volumes\/|\/AppTranslocation\//.test(process.execPath);
const EXTS = ['dcm', 'dicom', 'dic', 'ima'];
const previousFile = () => path.join(app.getPath('userData'), 'dicom-previous.json');

/** Run JavaScript for Automation (macOS' own scripting, for its file type settings); returns its JSON. */
function jxa(body) {
  return new Promise((resolve, reject) =>
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); ObjC.import('CoreServices');\n(function () {${body}})()`], { encoding: 'utf8', timeout: 20_000 }, (err, out, errOut) => {
      if (err) return reject(new Error(String(errOut || err.message).trim()));
      try {
        resolve(JSON.parse(String(out).trim() || 'null'));
      } catch (e) {
        reject(e);
      }
    }),
  );
}

/** An empty file of each type, to ask macOS about it. */
function examples(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return EXTS.map((x) => {
    const p = path.join(dir, `example.${x}`);
    if (!fs.existsSync(p)) fs.writeFileSync(p, Buffer.from([0]));
    return p;
  });
}

/** Per file type: macOS' name for it, and the app that opens it. */
const askTypes = (files) =>
  jxa(`
  const ws = $.NSWorkspace.sharedWorkspace;
  return JSON.stringify(${JSON.stringify(files)}.map((p) => {
    const type = ObjC.unwrap(ws.typeOfFileError($(p), null)) || null;
    const url = ws.URLForApplicationToOpenURL($.NSURL.fileURLWithPath($(p)));
    const at = url.isNil() ? null : ObjC.unwrap(url.path);
    const id = at ? ObjC.unwrap($.NSBundle.bundleWithPath($(at)).bundleIdentifier) || null : null;
    return { file: p, type, app: at, id };
  }));`);

/** Set the app (by its id) for file types. */
const setTypes = (list) =>
  jxa(`
  return JSON.stringify(${JSON.stringify(list)}.map(([type, id]) => $.LSSetDefaultRoleHandlerForContentType($(type), 0xffffffff, $(id))));`);

/** Only DICOM's types: ".ima" also means an audio file to macOS – left alone then. */
const isDicomType = (t) => !!t.type && (/dicom/i.test(t.type) || (t.type.startsWith('dyn.') && !t.file.endsWith('.ima')) || t.file.endsWith('.dcm'));

async function dicomStatus(dir) {
  if (!canRegister()) return { supported: false };
  const [dcm] = await askTypes(examples(dir));
  const ours = dcm.id === BUNDLE_ID;
  return {
    supported: true,
    registered: ours,
    isDefault: ours,
    other: ours || !dcm.app ? null : path.basename(dcm.app, '.app'),
    detail: dcm,
  };
}

/**
 * Has macOS changed it? Up to macOS 15 at once; from macOS 26 on it first asks the user in a window of
 * its own (Use “…” / Keep “…”): told to the page (asking), which looks again until it is answered.
 */
async function settled(dir, on) {
  let st = await dicomStatus(dir);
  for (let i = 0; i < 4 && st.isDefault !== on; i++) {
    await new Promise((r) => setTimeout(r, 300));
    st = await dicomStatus(dir);
  }
  return { ...st, asking: st.isDefault !== on };
}

async function dicomOn(dir) {
  // (only what does not open here yet: from macOS 26 on each is a question of macOS')
  const types = (await askTypes(examples(dir))).filter((t) => isDicomType(t) && t.id !== BUNDLE_ID);
  // (what opened them before: given back when this is switched off)
  const before = {};
  for (const t of types) if (t.id) before[t.type] = t.id;
  if (Object.keys(before).length) fs.writeFileSync(previousFile(), JSON.stringify(before));
  if (types.length) await setTypes([...new Set(types.map((t) => t.type))].map((t) => [t, BUNDLE_ID]));
  return settled(dir, true);
}

async function dicomOff(dir) {
  let before = {};
  try {
    before = JSON.parse(fs.readFileSync(previousFile(), 'utf8'));
  } catch {
    /* nothing opened them before */
  }
  // (.dcm, and the others that had an app of their own before)
  const types = (await askTypes(examples(dir))).filter((t) => t.id === BUNDLE_ID && (t.file.endsWith('.dcm') || before[t.type]));
  // macOS has no "no app": without an earlier one, the text editor – as for any unknown file
  if (types.length) await setTypes([...new Set(types.map((t) => t.type))].map((t) => [t, before[t] || 'com.apple.TextEdit']));
  return settled(dir, false);
}

module.exports = { IS_MAC, macMenu, macFiles, offerApplications, dicomStatus, dicomOn, dicomOff };
