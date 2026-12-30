// Scans panel: intraoral / surface scans (STL, PLY, OBJ) – import, placement, appearance, export.

import { readMeshFile } from '../meshio';
import { SCAN_KINDS, Scan, ScanKind, createScan, placementLabel } from '../scans';
import { showExportStl } from '../exportStl';
import { $, app, fromHex, hideLoading, rgbCss, setList, setStatus, showLoading, toHex, escapeHtml } from './shell';
import { exportHooks } from './save';
import { feature, retryable, withFeature } from './lazy';

// loaded when first used (not with the page)
const alignment = retryable(() => import('../alignUi'));
const meshEditor = retryable(() => import('./meshEditor'));
const dualScan = retryable(() => import('./dualScanUi'));

const scanList = $('scan-list');
const scanInput = $<HTMLInputElement>('scan-input');
const scanName = $<HTMLInputElement>('scan-name');
const scanColor = $<HTMLInputElement>('scan-color');
const scanKind = $<HTMLSelectElement>('scan-kind');
const scanOpacity = $<HTMLInputElement>('scan-opacity');
const scanVcol = $<HTMLInputElement>('scan-vcol');
const alignHooks = { setStatus, showLoading, hideLoading };
scanKind.innerHTML = SCAN_KINDS.map((k) => `<option value="${k.kind}">${k.label}</option>`).join('');
const activeScan = (): Scan | null => app.scans.find((s) => s.id === app.activeScanId) ?? null;

$('btn-scan-import').onclick = () => {
  if (!app.vol) {
    setStatus('Open a CBCT first – the scan is placed in it.', true);
    return;
  }
  scanInput.click();
};
scanInput.onchange = async () => {
  const files = Array.from(scanInput.files ?? []);
  scanInput.value = '';
  await importScans(files);
};

/**
 * Set by a tool that places scans itself (Testing → Align without teeth): it takes a new scan in, and
 * the question how to place it is not asked. False: not open.
 */
export const scanTaker: { take: (s: Scan) => boolean } = { take: () => false };

/** Read STL / PLY / OBJ files and ask how to place each one. */
export async function importScans(files: File[]) {
  for (const f of files) {
    try {
      showLoading(`Reading ${f.name}…`, 0.3);
      await new Promise((r) => setTimeout(r, 0));
      const mesh = await readMeshFile(f);
      const scan = createScan(f.name, mesh);
      const taken = scanTaker.take(scan);
      app.scans.push(scan);
      app.activeScanId = scan.id;
      hideLoading();
      app.changed();
      setStatus(`${f.name}: ${(mesh.idx.length / 3).toLocaleString()} triangles${mesh.col ? ', with colours' : ''}`);
      if (!taken) withFeature('scan alignment', alignment, (m) => m.showPlacement(app, scan, alignHooks));
    } catch (e) {
      console.error(e);
      setStatus(`${f.name}: ${(e as Error).message}`, true);
    } finally {
      hideLoading();
    }
  }
}

// the demo phantom's made-up lower-jaw scan (for trying the surgical guide without a real scan)
const demoJaw = retryable(() => import('../demoJaw'));
export const DEMO_SCAN_FILE = 'demo-lower-jaw.stl';
const isDemo = () => app.vol?.info.source === 'Demo phantom';
/** Add the demo's lower-jaw scan (once), aligned; resolves to its id. */
export async function addDemoScan(): Promise<number | null> {
  if (!isDemo()) return null;
  const had = app.scans.find((s) => s.fileName === DEMO_SCAN_FILE);
  if (had) return had.id;
  showLoading('Making the demo scan…', 0.3);
  try {
    const m = await feature('the demo scan', demoJaw);
    const jaw = await m.demoLowerJaw();
    const scan = createScan(DEMO_SCAN_FILE, { pos: jaw.pos, idx: jaw.idx, col: null }, 'lower');
    Object.assign(scan, { name: 'Lower jaw (demo)', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], placement: { method: 'original' } });
    app.scans.push(scan);
    app.activeScanId = scan.id;
    app.changed();
    setStatus(`Demo lower-jaw scan added: ${(jaw.idx.length / 3).toLocaleString('en')} triangles, aligned.`);
    return scan.id;
  } catch (e) {
    setStatus((e as Error).message, true);
    return null;
  } finally {
    hideLoading();
  }
}
$('btn-demo-scan').onclick = () => void addDemoScan();

scanName.oninput = () => {
  const s = activeScan();
  if (s) {
    s.name = scanName.value || s.fileName;
    app.changed();
  }
};
scanColor.oninput = () => {
  const s = activeScan();
  if (!s) return;
  const h = scanColor.value;
  s.color = fromHex(h);
  s.vertexColors = false;
  app.changed();
};
scanKind.onchange = () => {
  const s = activeScan();
  if (!s) return;
  s.kind = scanKind.value as ScanKind;
  app.changed();
};
scanOpacity.oninput = () => {
  const s = activeScan();
  if (!s) return;
  s.opacity = Number(scanOpacity.value);
  app.changed();
};
scanVcol.onchange = () => {
  const s = activeScan();
  if (!s) return;
  s.vertexColors = scanVcol.checked;
  app.changed();
};
$('btn-scan-align').onclick = () => {
  const s = activeScan();
  if (s) withFeature('scan alignment', alignment, (m) => m.showAlignment(app, s, alignHooks));
};
$('btn-scan-place').onclick = () => {
  const s = activeScan();
  if (s) withFeature('scan alignment', alignment, (m) => m.showPlacement(app, s, alignHooks));
};
$('btn-scan-mesh').onclick = async () => {
  const s = activeScan();
  if (!s) return;
  const m = await feature('the mesh editor', meshEditor).catch(() => null);
  if (!m) return;
  const edited = await m.editMesh(s.mesh, { title: `Edit mesh – ${s.name}`, color: s.color, okLabel: 'Apply' });
  if (!edited || edited === s.mesh) return;
  s.mesh = edited;
  app.changed();
  setStatus(`“${s.name}” edited: ${(edited.idx.length / 3).toLocaleString()} triangles – Ctrl+Z undoes it.`);
};
// the dual scan protocol (a denture CBCT placed by its markers)
$('btn-dual-scan').onclick = () => {
  if (!app.vol) {
    setStatus('Open the patient’s CBCT (with the denture in the mouth) first – the denture is placed in it.', true);
    return;
  }
  withFeature('the dual scan', dualScan, (m) => m.openDualScan());
};
$('btn-scan-export').onclick = () => {
  const s = activeScan();
  if (!s?.transform) {
    setStatus('Place the scan first (Align… or Place…).', true);
    return;
  }
  showExportStl(app, exportHooks, { scanId: s.id });
};
$('btn-scan-delete').onclick = () => {
  const s = activeScan();
  if (!s) return;
  setStatus(`“${s.name}” deleted – Ctrl+Z brings it back.`);
  app.scans = app.scans.filter((x) => x !== s);
  app.activeScanId = null;
  app.changed();
};
$<HTMLInputElement>('scan-show-2d').onchange = (e) => {
  app.showScanContours = (e.target as HTMLInputElement).checked;
  app.changed();
};

export function refreshScanUi() {
  setList(
    scanList,
    app.scans.map((s) => ({
      key: String(s.id),
      sel: s.id === app.activeScanId,
      html: `<span class="swatch" style="background:${rgbCss(s.color)}"></span><span class="name">${escapeHtml(s.name)}</span><span class="dim">${s.transform ? '' : 'not placed'}</span><button data-act="eye" class="${s.visible ? '' : 'off'}" title="Show / hide">${s.visible ? 'Hide' : 'Show'}</button>`,
      onClick: () => {
        app.activeScanId = s.id === app.activeScanId ? null : s.id;
        app.changed();
      },
      onButton: () => {
        s.visible = !s.visible;
        app.changed();
      },
    })),
  );
  $<HTMLInputElement>('scan-show-2d').checked = app.showScanContours;
  const s = activeScan();
  $('scan-edit').classList.toggle('hidden', !s);
  $('btn-scan-import').toggleAttribute('disabled', !app.vol);
  $('demo-scan-box').classList.toggle('hidden', !isDemo());
  $('btn-demo-scan').toggleAttribute('disabled', app.scans.some((x) => x.fileName === DEMO_SCAN_FILE));
  if (!s) return;
  if (document.activeElement !== scanName) scanName.value = s.name;
  if (document.activeElement !== scanColor) scanColor.value = toHex(s.color);
  scanKind.value = s.kind;
  if (document.activeElement !== scanOpacity) scanOpacity.value = String(s.opacity);
  $('scan-vcol-row').classList.toggle('hidden', !s.mesh.col);
  $('btn-scan-export').toggleAttribute('disabled', !s.transform);
  scanVcol.checked = s.vertexColors;
  const fit = s.placement?.target ? ` on ${s.placement.target}` : '';
  $('scan-info').textContent = `${s.fileName} · ${(s.mesh.idx.length / 3).toLocaleString()} triangles · ${placementLabel(s)}${fit}`;
}
