// ⚙ Settings → Offline use: download every part of the app that otherwise loads when first used
// (src/offline.ts), with its size before and its progress while downloading; afterwards it says
// which version is kept. When a new version has been deployed it says the copy is out of date and
// offers to update it (also with a dot on the Settings button and a note in the status bar). The AI
// model is a separate tick box with its size.

import { BuildInfo, askPersistent, currentBuild, downloadBytes, downloadForOffline, modelBytes, offlineState, savedOffline } from '../offline';
import { $, setStatus } from './shell';
import { IS_DESKTOP } from '../desktop';

const section = $('settings-offline');
const status = $('offline-status');
const btn = $<HTMLButtonElement>('btn-offline');
const modelBox = $<HTMLInputElement>('offline-model');
const modelLabel = $('offline-model-label');
const bar = $('offline-progress');
const settingsBtn = $('btn-settings');

const mb = (b: number) => `${Math.max(1, Math.round(b / 1e6))} MB`;
const versionOf = (app: string, built: string) => `version ${app} of ${built}`;

let build: BuildInfo | null = null;
let busy = false;
let persisted: boolean | null = null;

/** Show what is kept (the popover is opened, or a download ended). */
export async function refreshOffline() {
  // the Windows app: everything is installed with it
  if (IS_DESKTOP) return;
  build ??= await currentBuild();
  // (the development server has no build list: nothing to download)
  section.classList.toggle('hidden', !build || typeof caches === 'undefined');
  if (!build || busy) return;
  const b = build;
  const st = await offlineState(b);
  modelLabel.textContent = st.model
    ? `The two AI segmentation models (${mb(modelBytes(b))}) are kept offline too`
    : `Also the two AI segmentation models (${mb(modelBytes(b))}) – for Automatic segmentation without a network`;
  modelBox.checked ||= st.model;
  modelBox.disabled = st.model;
  // the size of what the button fetches: the app's files, and the model when ticked
  const size = modelBox.checked && !st.model ? `${mb(downloadBytes(b))} + ${mb(modelBytes(b))} AI models` : mb(downloadBytes(b));
  const outdated = !st.complete && !!st.saved && st.saved.version !== b.version;
  settingsBtn.classList.toggle('notice', outdated);
  const noWorker = 'serviceWorker' in navigator && !navigator.serviceWorker.controller;
  if (st.complete) {
    const extra = persisted === false ? ' The browser may remove it when space runs low.' : '';
    status.textContent = `✓ Available offline – ${versionOf(b.app, b.built)}${st.model ? ', with the AI models' : ''}.${extra}`;
    btn.textContent = !st.model && modelBox.checked ? `Download the AI models (${mb(modelBytes(b))})` : 'Check again';
    btn.classList.toggle('hidden', !(modelBox.checked && !st.model));
  } else {
    btn.classList.remove('hidden');
    if (outdated) {
      status.textContent = `A new version is here: the offline copy (${versionOf(st.saved!.app, st.saved!.built)}) is out of date – this is ${versionOf(b.app, b.built)}.`;
      btn.textContent = `Update the offline copy (${size})`;
    } else if (st.saved) {
      status.textContent = 'Partly available offline – the browser has removed some of the files.';
      btn.textContent = `Download again (${size})`;
    } else {
      status.textContent = `Waxup, scan alignment, the mesh editor, the dual scan, the PDF report, image codecs and the AI runtime load when first used. Download them all to work without a network.`;
      btn.textContent = `Download everything for offline use (${size})`;
    }
  }
  if (noWorker) status.textContent += ' (Used once the page has been reloaded.)';
  status.classList.toggle('warn', outdated);
}

modelBox.onchange = () => void refreshOffline();

btn.onclick = async () => {
  if (!build || busy) return;
  busy = true;
  btn.disabled = true;
  modelBox.disabled = true;
  bar.classList.remove('hidden');
  const fill = bar.firstElementChild as HTMLElement;
  try {
    persisted = await askPersistent();
    const withModel = modelBox.checked;
    await downloadForOffline(build, withModel, (done, total) => {
      const pct = total ? Math.round((100 * done) / total) : 100;
      fill.style.width = `${pct}%`;
      bar.setAttribute('aria-valuenow', String(pct));
      status.textContent = `Downloading… ${mb(done)} of ${mb(total)}`;
    });
    setStatus(`Available offline – ${versionOf(build.app, build.built)}${withModel ? ', with the AI models' : ''}.`);
  } catch (e) {
    setStatus(`The download for offline use stopped: ${(e as Error).message}. What was downloaded is kept – try again to finish it.`, true);
  } finally {
    busy = false;
    btn.disabled = false;
    bar.classList.add('hidden');
    fill.style.width = '0';
    void refreshOffline();
  }
};

// A new version deployed since the last download: say so once (the copy is updated from Settings).
if (savedOffline() && navigator.onLine)
  setTimeout(async () => {
    build ??= await currentBuild();
    if (!build) return;
    const st = await offlineState(build);
    if (st.complete || !st.saved || st.saved.version === build.version) return;
    settingsBtn.classList.add('notice');
    setStatus('A new version of the app is here: the copy kept for offline use is out of date – Settings → Update the offline copy.');
  }, 4000);
