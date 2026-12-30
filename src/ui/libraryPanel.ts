// Implants panel → Implant library: no library is on the website – people import a library file
// (.qdplib) from their computer. It is kept in this browser (instant, also offline); a newer
// version imported later replaces it.

import { $, app } from './shell';
import { LibraryFile, allLibrarySleeves, implantIndex, installLibrary, installedLibrary, loadImplantIndex, readLibraryFile, removeInstalledLibrary } from '../implantLibrary';
import { refreshImplantsPanel } from './implantsPanel';
import { ask } from './dialog';
import { retryable, withFeature } from './lazy';
import { loadGuideDesigner } from './guideLoad';
import { testingUnlocked } from './testingLock';

const creator = retryable(() => import('../creator/creator'));

$('btn-lib-calibration').onclick = () =>
  loadGuideDesigner()
    .then((m) => m.calibration())
    .catch(() => {});

const box = $<HTMLDetailsElement>('lib-box');
const status = $('lib-status');
const badge = $('lib-badge');
const bar = $('lib-progress');
const btnImport = $<HTMLButtonElement>('btn-lib-import');
const btnRemove = $<HTMLButtonElement>('btn-lib-remove');
const input = $<HTMLInputElement>('lib-input');

const mb = (b: number) => `${Math.max(1, Math.round(b / 1e6))} MB`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

let busy: number | null = null; // progress 0..1 while importing
let error = '';

function render() {
  const lib = installedLibrary();
  const ix = implantIndex();
  badge.classList.toggle('hidden', !!lib);
  bar.classList.toggle('hidden', busy === null);
  btnImport.classList.toggle('primary', !lib);
  btnImport.disabled = busy !== null;
  btnRemove.classList.toggle('hidden', !lib || busy !== null);
  // calibration pieces for the library's sleeves (implant and pin sleeves) – part of the guide module
  $('btn-lib-calibration').classList.toggle('hidden', !allLibrarySleeves().length || !testingUnlocked());
  let text: string;
  if (busy !== null) {
    const pct = Math.round(busy * 100);
    (bar.firstElementChild as HTMLElement).style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
    text = 'Importing the implant library …';
  } else if (lib) {
    const brands = ix?.brands.length;
    text = `<b>Version ${lib.library}</b> · imported ${day(lib.date)} · ${brands ? `${brands} range${brands === 1 ? '' : 's'}, ` : ''}${lib.systems} systems, ${mb(lib.bytes)}. Kept in this browser: implants load instantly, also offline. Import a newer library file to update it.`;
  } else
    text =
      'No implant library in this browser – generic implants only. Import a library file (<b>.qdplib</b>) of open-source or generic implant models from your computer; it stays in this browser.';
  if (error) text += `<br><span class="error-text">${error}</span>`;
  status.innerHTML = text;
}

/** Import a library file (also from a drop or the Implant selector). */
export async function importLibraryFile(file: File): Promise<boolean> {
  error = '';
  let lib: LibraryFile;
  try {
    lib = await readLibraryFile(file);
  } catch (e) {
    error = (e as Error).message;
    box.open = true;
    render();
    return false;
  }
  return useLibrary(lib);
}

/** Use a library (read from a file, or made in the library creator) in this browser. */
export async function useLibrary(lib: LibraryFile): Promise<boolean> {
  error = '';
  try {
    const cur = installedLibrary();
    if (
      cur &&
      lib.summary.library < cur.library &&
      !(await ask({
        title: 'Use an older implant library?',
        text: `This file holds version ${lib.summary.library} of the implant library – older than version ${cur.library}, which is in use. Replace it with the older version?`,
        ok: `Use version ${lib.summary.library}`,
        danger: true,
      }))
    )
      return false;
    if (
      cur &&
      lib.summary.library === cur.library &&
      !(await ask({ title: 'Import the implant library again?', text: `Version ${cur.library} of the implant library is already in use. Import it again?`, ok: 'Import again' }))
    )
      return false;
    box.open = true;
    busy = 0;
    render();
    const meta = await installLibrary(lib, (f) => {
      busy = f;
      render();
    });
    // implants of the plan take the (possibly updated) models' dimensions
    for (const imp of app.implants) if (imp.lib) app.applyModel(imp, imp.lib.id);
    app.onStatus(`Implant library version ${meta.library} imported – ${meta.systems} systems, kept in this browser.`);
    return true;
  } catch (e) {
    const m = (e as Error).message;
    error = /quota/i.test(m) ? 'Not enough storage space in this browser for the library.' : m;
    box.open = true;
    return false;
  } finally {
    busy = null;
    refreshImplantsPanel();
    app.changed();
    render();
  }
}

/** Ask for a library file. */
export function chooseLibraryFile() {
  input.value = '';
  input.click();
}

btnImport.onclick = chooseLibraryFile;
// the library creator: loaded when first opened
$('btn-lib-create').onclick = () => withFeature('the library creator', creator, (m) => void m.openCreator({ useLibrary }));
input.onchange = () => {
  const f = input.files?.[0];
  if (f) void importLibraryFile(f);
};
btnRemove.onclick = async () => {
  if (
    !(await ask({
      title: 'Remove the implant library?',
      text: 'It is taken out of this browser. Plans keep their implants’ models; they are drawn as generic implants until a library is imported again.',
      ok: 'Remove',
      danger: true,
    }))
  )
    return;
  await removeInstalledLibrary();
  error = '';
  app.onStatus('Implant library removed from this browser.');
  refreshImplantsPanel();
  app.changed();
  render();
};

box.addEventListener('toggle', () => box.open && render());
// The section starts collapsed: with no library imported its summary says so (None), and the
// Implant selector offers "Import a library…" – the controls above stay in view.
void loadImplantIndex()
  .catch(() => null)
  .then(() => render());
