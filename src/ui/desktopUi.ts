// The Windows and Mac program: its version in ⚙ Settings, and new versions. It looks for one when it starts
// (and every 12 hours while it runs) unless that is switched off, and only tells the user: a note
// with Download (the installer opens in their browser) and Later; a dot on the Settings button while
// a newer version is there. Nothing is downloaded or installed by the app itself. Also: whether a
// double-clicked DICOM file opens here with its whole folder (the user's choice).

import { closePopovers } from './popover';
import { DESKTOP_MAC, DicomStatus, UpdateCheck, desktop } from '../desktop';
import { $, setStatus } from './shell';

const AUTO_KEY = 'qdp.desktopAutoUpdate';
const LATER_KEY = 'qdp.desktopUpdateLater';
const EVERY_MS = 12 * 3600_000;

const mb = (b: number) => `${Math.max(1, Math.round(b / 1e6))} MB`;
const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* storage unavailable */
  }
}

export const autoCheck = () => read(AUTO_KEY) !== 'off';

let last: UpdateCheck | null = null;
let version = '';

/** Open the installer (or the release page) in the user's browser. */
async function download(u: UpdateCheck) {
  const url = u.download ?? u.page;
  if (!url || !desktop) return;
  try {
    await desktop.openExternal(url);
    setStatus(
      DESKTOP_MAC
        ? `Version ${u.latest} is downloading in your browser. Quit this app (⌘Q), open the .dmg and drag it onto Applications (Replace) – your settings, libraries and projects are kept.`
        : `Version ${u.latest} is downloading in your browser. Close this app, then run the installer – your settings, libraries and projects are kept.`,
    );
  } catch {
    setStatus('Could not open your browser for the download.', true);
  }
}

/** The note in the corner: a newer version is there. */
function showNote(u: UpdateCheck) {
  let el = document.getElementById('update-note');
  if (!el) {
    el = document.createElement('div');
    el.id = 'update-note';
    el.className = 'update-note';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.innerHTML = `
    <div class="un-text"><b>A new version is available: ${u.latest}</b>
      <span class="muted">You have ${u.current}${u.published ? ` · published ${day(u.published)}` : ''}. Install it when it suits you – nothing changes until you do.</span></div>
    <div class="un-actions">
      <button class="primary un-download">Download${u.size ? ` (${mb(u.size)})` : ''}</button>
      <button class="un-notes" title="What is new, on the release page">What's new</button>
      <button class="un-later" title="Remind me of the next version">Later</button>
    </div>`;
  el.classList.remove('hidden');
  el.querySelector<HTMLButtonElement>('.un-download')!.onclick = () => {
    void download(u);
    hideNote();
  };
  el.querySelector<HTMLButtonElement>('.un-notes')!.onclick = () => u.page && void desktop?.openExternal(u.page).catch(() => {});
  el.querySelector<HTMLButtonElement>('.un-later')!.onclick = () => {
    write(LATER_KEY, u.latest ?? '');
    hideNote();
  };
}
const hideNote = () => document.getElementById('update-note')?.classList.add('hidden');

/** The graphics card drawing the app (from WebGL: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 … Direct3D11 …)"). */
export function graphicsCard(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const m = raw.match(/^ANGLE \([^,]*,\s*(.+?)\s*(\(0x[0-9a-f]+\)|Direct3D|OpenGL|Vulkan|,)/i);
    return (m ? m[1] : raw).trim();
  } catch {
    return '';
  }
}
const integrated = (name: string) => /intel|microsoft basic|swiftshader|llvmpipe/i.test(name);
let gpu: string | null = null;

/** Settings: the program's version and what the last check found. */
function render() {
  gpu ??= graphicsCard();
  const card = $('winapp-gpu');
  card.textContent = gpu
    ? `Graphics card: ${gpu}.${integrated(gpu) && !DESKTOP_MAC ? ' If this computer also has an NVIDIA or AMD card: Windows Settings → System → Display → Graphics → Quick DICOM Planning → High performance, then start the app again.' : ''}`
    : `Graphics card: none available to the app (3D drawing is off)${DESKTOP_MAC ? '' : ' – update the graphics driver'}.`;
  card.classList.toggle('warn', !gpu || (integrated(gpu) && !DESKTOP_MAC));
  const status = $('winapp-status');
  const upd = $('winapp-update');
  status.textContent = `Version ${version} · everything is installed on this computer: it works without a network.`;
  $('btn-settings').classList.toggle('notice', !!last?.available);
  upd.classList.toggle('warn', !!last && !last.ok);
  $('btn-winapp-download').classList.toggle('hidden', !last?.available);
  if (!last) upd.textContent = autoCheck() ? 'Looking for a new version…' : 'Not looking for new versions by itself.';
  else if (!last.ok) upd.textContent = `Could not look for a new version: ${last.error}.`;
  else if (last.available) upd.textContent = `Version ${last.latest} is available${last.published ? ` (published ${day(last.published)})` : ''}. Download it and ${DESKTOP_MAC ? 'put it into Applications' : 'run the installer'} when it suits you.`;
  else upd.textContent = `This is the latest version (checked ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}).`;
}

/** Look for a new version; `asked`: from the Check now button (the note shows even after Later). */
export async function checkNow(asked = false): Promise<UpdateCheck | null> {
  if (!desktop) return null;
  const btn = $<HTMLButtonElement>('btn-winapp-check');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    last = await desktop.checkForUpdate();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check now';
  }
  render();
  if (last.available && (asked || read(LATER_KEY) !== last.latest)) showNote(last);
  return last;
}

// ---- DICOM files: a double-click opens the whole scan ----

let dicom: DicomStatus | null = null;
let dicomAsked = false;
/** macOS (26 and later) asks the user before it changes the app for DICOM files: what was chosen here */
let macAsks: { on: boolean; until: number } | null = null;
let macTimer = 0;

function renderDicom() {
  const row = $('winapp-dicom-row');
  row.classList.toggle('hidden', !dicom?.supported);
  if (!dicom?.supported) return;
  const box = $<HTMLInputElement>('winapp-dicom');
  const st = $('winapp-dicom-status');
  box.checked = macAsks ? macAsks.on : !!dicom.registered;
  const waiting = !!dicom.registered && !dicom.isDefault;
  $('btn-winapp-dicom-ask').classList.toggle('hidden', !waiting);
  st.classList.toggle('warn', (waiting && !dicomAsked) || !!macAsks);
  if (macAsks) {
    st.textContent = macAsks.on
      ? 'macOS now asks which app opens these files: click Use “Quick DICOM Planning”.'
      : 'macOS now asks which app opens these files: click Use “…” to leave Quick DICOM Planning.';
  } else if (DESKTOP_MAC) {
    st.textContent = dicom.registered
      ? 'On: double-click any .dcm file of a scan in Finder – the whole folder opens here. macOS may ask once to allow a folder (Documents, Desktop …): Allow.'
      : `Off${dicom.other ? ` – macOS opens .dcm files with ${dicom.other}` : ''}. Switch it on to open a CBCT by double-clicking any of its files.`;
  } else if (!dicom.registered) st.textContent = 'Off. Switch it on to open a CBCT by double-clicking any of its files.';
  else if (dicom.isDefault) st.textContent = 'On: double-click any .dcm file of a scan in Explorer – the whole folder opens here.';
  else if (dicomAsked)
    st.textContent = 'Windows now asks which app opens .dcm files: choose Quick DICOM Planning and tick “Always use this app”.';
  else
    st.textContent = `Windows still opens .dcm files with ${dicom.other ?? 'another app'}. Click “Choose in Windows…”, choose Quick DICOM Planning and tick “Always use this app”.`;
}

async function refreshDicom() {
  if (!desktop) return;
  try {
    dicom = await desktop.dicomStatus();
  } catch {
    dicom = null;
  }
  if (dicom?.isDefault) dicomAsked = false;
  renderDicom();
}

const macChanged = (on: boolean) => setStatus(on ? 'DICOM files now open here with a double-click (the whole scan).' : 'DICOM files no longer open here with a double-click.');

/** Look again until macOS' question is answered (Use), or it was not for a while (Keep, or left open). */
function followMacQuestion(on: boolean) {
  clearInterval(macTimer);
  macAsks = { on, until: Date.now() + 60_000 };
  setStatus('Answer the question macOS shows to change how DICOM files open.');
  macTimer = window.setInterval(async () => {
    const st = await desktop!.dicomStatus().catch(() => null);
    if (!macAsks || macAsks.on !== on) return;
    const done = !!st && !!st.isDefault === on;
    if (!done && Date.now() < macAsks.until) return;
    clearInterval(macTimer);
    macAsks = null;
    if (st) dicom = st;
    if (done) macChanged(on);
    else setStatus('macOS did not change it. By hand: select a .dcm file in Finder → File → Get Info → Open with → choose the app → Change All…', true);
    renderDicom();
  }, 1000);
}

async function setDicom(on: boolean) {
  if (!desktop) return;
  const box = $<HTMLInputElement>('winapp-dicom');
  box.disabled = true;
  clearInterval(macTimer);
  macAsks = null;
  try {
    const r = await desktop.setDicom(on);
    dicomAsked = !!r.asked;
    dicom = r;
    if (DESKTOP_MAC) return r.asking ? followMacQuestion(on) : macChanged(on);
    setStatus(on ? (r.isDefault ? 'DICOM files now open here with a double-click (the whole scan).' : 'Set up – choose Quick DICOM Planning in the window Windows shows.') : 'DICOM files no longer open here with a double-click.');
  } catch {
    setStatus('Could not change how DICOM files open.', true);
  } finally {
    box.disabled = false;
    renderDicom();
  }
}

export async function initDesktop() {
  if (!desktop) return;
  document.body.classList.add('desktop-app');
  // a scan or project in each tab
  const newTab = $('btn-new-tab');
  newTab.classList.remove('hidden');
  newTab.onclick = () => {
    closePopovers();
    void desktop!.newTab();
  };
  const info = await desktop.info();
  version = info.version;
  $('settings-winapp').classList.remove('hidden');
  if (DESKTOP_MAC) {
    $('winapp-title').textContent = 'Mac app';
    newTab.querySelector('.kbd')!.textContent = '⌘T';
    $('winapp-dicom').parentElement!.title = '.dcm, .dicom, .dic and .ima files';
  }
  const box = $<HTMLInputElement>('winapp-auto');
  box.checked = autoCheck();
  box.onchange = () => {
    write(AUTO_KEY, box.checked ? 'on' : 'off');
    render();
    if (box.checked && !last) void checkNow();
  };
  $('btn-winapp-check').onclick = () => void checkNow(true);
  $('btn-winapp-download').onclick = () => last && void download(last);
  render();
  $<HTMLInputElement>('winapp-dicom').onchange = (e) => void setDicom((e.target as HTMLInputElement).checked);
  $('btn-winapp-dicom-ask').onclick = async () => {
    dicomAsked = true;
    dicom = await desktop!.askDicom().catch(() => dicom);
    renderDicom();
  };
  // the choice is made in Windows' window: look again when the user comes back to the app
  window.addEventListener('focus', () => void refreshDicom());
  void refreshDicom();
  if (autoCheck()) {
    // a moment after starting (the app first), then twice a day while it stays open
    setTimeout(() => void checkNow(), 3000);
    setInterval(() => autoCheck() && void checkNow(), EVERY_MS);
  }
}
