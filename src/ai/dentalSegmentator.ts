// Automatic segmentation in the browser, with one of two models: jaws / teeth / canals with
// DentalSegmentator, or each tooth on its own with its pulp with TotalSegmentator (teethPlan.ts).
//
// Credits: DentalSegmentator – Dot G, et al. Journal of Dentistry (2024),
// doi:10.1016/j.jdent.2024.105130; weights doi:10.5281/zenodo.10829675 (CC BY 4.0); built on
// nnU-Net (Isensee F, et al. Nat Methods 2021). See dsPlan.ts / README.
// TotalSegmentator: see teethPlan.ts.

import type { App } from '../app';
import { Vec3, fromFrame } from '../math';
import { DS_CREDIT, DS_MODEL, contextBox, modelAxes, modelGrid, occlusalSplit, patchCount } from './dsPlan';
import { nonzeroBox } from './dsEngine';
import { PULP_LOWER, PULP_UPPER, isTeethModelClass, isToothClass, jawOfClass } from './aiClasses';
import { TEETH_AROUND, TEETH_CREDIT, TEETH_FIND, TEETH_NET } from './teethPlan';
import type { AiModel } from './modelCache';
import { dedicatedGpuHelp, findGpu, gpuBuffersTooSmall, inEdge } from './gpu';
import { RELEASES_PAGE, latestWindowsApp } from '../ui/windowsApp';
import { IS_DESKTOP } from '../desktop';
import type { StartMsg, WorkerMsg } from './dsWorker';
import { ServiceProgress, ServiceStatus, launchService, probeService, regionToLabels, segmentOnService, waitForService } from './desktopAi';

export interface AiHooks {
  setStatus(text: string, error?: boolean): void;
}

export type AiJaw = 'both' | 'upper' | 'lower';
/** DentalSegmentator classes of each jaw: maxilla & upper teeth / mandible, lower teeth, canals */
export const JAW_CLASSES: Record<'upper' | 'lower', number[]> = { upper: [1, 3], lower: [2, 4, 5] };
/** how far a single jaw's region reaches past the occlusal plane (its crowns, cusps interlocking) */
const JAW_OVERLAP = 6;

/** The world axis closest to the patient's superior direction, and its sign. */
function superiorAxis(app: App): { a: number; s: 1 | -1 } {
  const up = app.frame[2];
  let a = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(up[k]) > Math.abs(up[a])) a = k;
  return { a, s: up[a] >= 0 ? 1 : -1 };
}

const splitCache = new WeakMap<object, Map<string, number>>();
/**
 * World boxes (CT voxel centres) for a run: `out` = where labels are written (whole scan, crop
 * box, and for one jaw its side of the occlusal plane plus a small overlap), `lo` / `hi` = what the
 * network sees (that with real context around it).
 */
function regionBox(app: App, region: 'all' | 'crop', jaw: AiJaw = 'both'): { lo: Vec3; hi: Vec3; out: { lo: Vec3; hi: Vec3 } | null } {
  const vol = app.vol!;
  const scan = { lo: [0, 0, 0] as Vec3, hi: [(vol.nx - 1) * vol.spacing[0], (vol.ny - 1) * vol.spacing[1], (vol.nz - 1) * vol.spacing[2]] as Vec3 };
  if (region === 'all' && jaw === 'both') return { ...scan, out: null };
  const base = region === 'crop' ? cropBox(app) : scan;
  const out = { lo: [...base.lo] as Vec3, hi: [...base.hi] as Vec3 };
  if (jaw !== 'both') {
    const { a, s } = superiorAxis(app);
    let c = splitCache.get(vol);
    if (!c) splitCache.set(vol, (c = new Map()));
    const key = JSON.stringify([region, base, a]);
    let level = c.get(key);
    if (level === undefined) {
      level = occlusalSplit(vol.data, vol.dims, vol.spacing, base.lo, base.hi, a, vol.boneThreshold());
      c.set(key, level);
    }
    // the maxilla lies on the superior side
    const towardsPlus = (jaw === 'upper') === (s > 0);
    if (towardsPlus) out.lo[a] = Math.max(out.lo[a], level - JAW_OVERLAP);
    else out.hi[a] = Math.min(out.hi[a], level + JAW_OVERLAP);
    const box = contextBox(out.lo, out.hi, scan.lo, scan.hi, modelAxes(vol.info.patientAffine));
    // across the occlusal plane the overlap is context enough: no extra margin there (fewer tiles),
    // as long as the region stays one tile deep
    const k = modelAxes(vol.info.patientAffine).ax.indexOf(a);
    const tile = DS_MODEL.patch[k] * DS_MODEL.spacing[k] - 2 * vol.spacing[a];
    if (towardsPlus) box.lo[a] = Math.max(box.lo[a], Math.min(out.lo[a], box.hi[a] - tile));
    else box.hi[a] = Math.min(box.hi[a], Math.max(out.hi[a], box.lo[a] + tile));
    // a jaw that fits in one tile's height: exactly one row of tiles (the context beyond it trimmed)
    if (out.hi[a] - out.lo[a] <= tile && box.hi[a] - box.lo[a] > tile) {
      if (towardsPlus) box.hi[a] = Math.max(out.hi[a], box.lo[a] + tile);
      else box.lo[a] = Math.min(out.lo[a], box.hi[a] - tile);
    }
    return { ...box, out };
  }
  return { ...contextBox(out.lo, out.hi, scan.lo, scan.hi, modelAxes(vol.info.patientAffine)), out };
}

/** World bounding box of the crop box, inside the scan. */
function cropBox(app: App): { lo: Vec3; hi: Vec3 } {
  const vol = app.vol!;
  const full = { lo: [0, 0, 0] as Vec3, hi: [(vol.nx - 1) * vol.spacing[0], (vol.ny - 1) * vol.spacing[1], (vol.nz - 1) * vol.spacing[2]] as Vec3 };
  const { min, max } = app.crop;
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const f: Vec3 = [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]];
    const w = fromFrame(f, app.O, app.frame);
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], w[a]);
      hi[a] = Math.max(hi[a], w[a]);
    }
  }
  for (let a = 0; a < 3; a++) {
    lo[a] = Math.max(full.lo[a], lo[a]);
    hi[a] = Math.min(full.hi[a], hi[a]);
  }
  return { lo, hi };
}

/** Tiles to compute for a region at the standard (0.5) and fast (1) step. */
function tileCounts(app: App, region: 'all' | 'crop', jaw: AiJaw = 'both'): [number, number] {
  const vol = app.vol!;
  const r = regionBox(app, region, jaw);
  const b = nonzeroBox(vol.data, vol.dims, vol.spacing, r.lo, r.hi);
  const axes = modelAxes(vol.info.patientAffine);
  return [patchCount(modelGrid(b.lo, b.hi, vol.spacing, axes, 0.5)), patchCount(modelGrid(b.lo, b.hi, vol.spacing, axes, 1))];
}

/** Tiles of the teeth model: finding the teeth in the region, then (about) those around them. */
function teethTiles(app: App, region: 'all' | 'crop'): { find: number; run: [number, number] } {
  const vol = app.vol!;
  const r = regionBox(app, region);
  const axes = modelAxes(vol.info.patientAffine, TEETH_NET.want);
  // a dentition with what is kept around it, not larger than the region
  const teeth = [65, 55, 65].map((v) => v + 2 * TEETH_AROUND);
  const hi = [0, 0, 0] as Vec3;
  axes.ax.forEach((a, k) => (hi[a] = Math.min(teeth[k], r.hi[a] - r.lo[a])));
  const near = (step: number) => patchCount(modelGrid([0, 0, 0], hi, vol.spacing, axes, step, TEETH_NET));
  return { find: patchCount(modelGrid(r.lo, r.hi, vol.spacing, axes, 1, TEETH_FIND)), run: [near(0.5), near(1)] };
}

const TILE_MM = DS_MODEL.patch.map((p, k) => Math.round(p * DS_MODEL.spacing[k])).join(' × ');

const fmtTime = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

type AiEngine = 'browser' | 'desktop';
const escapeHtml = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ENGINE_KEY = 'qdp.aiEngine';
const MODEL_KEY = 'qdp.aiModel';
/**
 * The desktop AI service (the full model in nnU-Net, a separate Windows install) is not offered: the
 * web version of the model is used everywhere. Still reachable for development with ?ai=service.
 */
const SERVICE_OFFERED = new URLSearchParams(location.search).get('ai') === 'service';

let modal: HTMLDivElement | null = null;
let pill: HTMLDivElement | null = null;
let running: { cancel: () => void } | null = null;

export function showDentalSegmentator(app: App, hooks: AiHooks) {
  if (running) {
    // a run is going on: bring its window back
    modal?.classList.remove('hidden');
    pill?.classList.add('hidden');
    return;
  }
  const vol = app.vol;
  if (!vol) {
    hooks.setStatus('Open a CBCT first.', true);
    return;
  }
  const cropped = !app.cropIsFull();
  const countCache = new Map<string, [number, number]>();
  const countsFor = (region: 'all' | 'crop', jaw: AiJaw) => {
    const k = `${region}|${jaw}`;
    let c = countCache.get(k);
    if (!c) countCache.set(k, (c = tileCounts(app, region, jaw)));
    return c;
  };
  const hasJaws = app.seg.segments.some((g) => g.ai && !isTeethModelClass(g.ai.cls));
  const hasTeeth = app.seg.segments.some((g) => g.ai && isToothClass(g.ai.cls));
  let model: AiModel = 'dentalsegmentator';
  try {
    if (localStorage.getItem(MODEL_KEY) === 'totalsegmentator-teeth') model = 'totalsegmentator-teeth';
  } catch {
    /* default */
  }
  let engine: AiEngine = 'browser';
  try {
    if (SERVICE_OFFERED && localStorage.getItem(ENGINE_KEY) === 'desktop') engine = 'desktop';
  } catch {
    /* default */
  }
  modal?.remove();
  const m = document.createElement('div');
  modal = m;
  m.className = 'modal-backdrop';
  m.innerHTML = `
    <div class="modal ai-seg" role="dialog" aria-modal="true" aria-labelledby="ai-title">
      <header>
        <h2 id="ai-title">Automatic segmentation</h2>
        <button class="modal-close" title="Close (Esc)">×</button>
      </header>
      <div class="ai-setup">
        <div class="ai-models" role="radiogroup" aria-label="What to segment">
          <label><input type="radio" name="ai-model" value="dentalsegmentator" ${model === 'dentalsegmentator' ? 'checked' : ''} />
            <span><b>Jaws, teeth &amp; nerves</b><span class="muted small">Maxilla, mandible, upper and lower teeth in one piece each, mandibular canals. DentalSegmentator.</span></span></label>
          <label><input type="radio" name="ai-model" value="totalsegmentator-teeth" ${model === 'dentalsegmentator' ? '' : 'checked'} />
            <span><b>Each tooth &amp; pulp</b><span class="muted small">Every tooth on its own, numbered; pulp, crowns and bridges, implants. TotalSegmentator.</span></span></label>
        </div>
        <p class="intro small muted">Runs on this computer – the scan never leaves it. The two can be combined: run one after the other.</p>
        <p class="small ai-teeth-only">The <b>pulp</b> is found in the lower teeth and in some upper molars only: this model has not learnt the pulp of the
          other upper teeth. It works on a 0.5 mm grid – the chamber and wide canals, not thin root canals. Metal may split or cut a tooth.</p>
        ${
          SERVICE_OFFERED
            ? `<h4>Runs on</h4>
        <label class="check"><input type="radio" name="ai-engine" value="browser" ${engine === 'browser' ? 'checked' : ''} /> This browser – the web version of the model (62 MB, half-precision weights)</label>
        <label class="check"><input type="radio" name="ai-engine" value="desktop" ${engine === 'desktop' ? 'checked' : ''} /> Desktop AI service – the full model in the official nnU-Net, with mirrored passes (Windows, fastest with an NVIDIA card)</label>`
            : ''
        }
        <div class="ai-desktop small hidden" id="ai-desktop"></div>
        <h4>Region</h4>
        <label class="check"><input type="radio" name="ai-region" value="all" ${cropped ? '' : 'checked'} /> Whole scan</label>
        <label class="check ${cropped ? '' : 'disabled'}"><input type="radio" name="ai-region" value="crop" ${cropped ? 'checked' : 'disabled'} /> Inside the crop box ${cropped ? '(faster)' : '(no crop box set)'}</label>
        <div class="ai-jaws-only">
        <h4>Jaws</h4>
        <label class="check"><input type="radio" name="ai-jaw" value="both" checked /> Both jaws</label>
        <label class="check"><input type="radio" name="ai-jaw" value="upper" /> Maxilla only – maxilla &amp; upper teeth</label>
        <label class="check"><input type="radio" name="ai-jaw" value="lower" /> Mandible only – mandible, lower teeth &amp; canals</label>
        <p class="muted small">One jaw: the scan is split at the occlusal plane (found automatically) and only that side is computed – faster.
          ${hasJaws ? 'The other jaw’s automatic segments are kept.' : 'The other jaw can be added later.'}</p>
        </div>
        <div class="ai-browser-only">
          <h4>Quality</h4>
          <label class="check"><input type="radio" name="ai-step" value="0.5" checked /> Standard – overlapping tiles, as the original model</label>
          <label class="check"><input type="radio" name="ai-step" value="1" /> Fast – about 4× quicker, slightly less accurate at the tile borders</label>
        </div>
        <p class="muted small" id="ai-est"></p>
        <div class="ai-gpu small ai-browser-only" id="ai-gpu">Checking the graphics card…</div>
        <p class="muted small" id="ai-replaces"></p>
        <p class="muted small ai-browser-only">${IS_DESKTOP ? '' : 'The first run of each model downloads it (62 MB), later runs use the saved copy. '} A graphics card (WebGPU, Chrome / Edge) makes it many times faster than the CPU.</p>
      </div>
      <div class="ai-run hidden">
        <div class="ai-phase" id="ai-phase">Starting…</div>
        <div class="ai-bar"><div id="ai-bar-fill"></div></div>
        <div class="muted small" id="ai-detail"></div>
        <ul class="ai-notes" id="ai-notes"></ul>
        <div class="ai-winapp small hidden" id="ai-winapp"></div>
      </div>
      <div class="ai-credit small ai-jaws-only">
        <b>DentalSegmentator</b> by Gauthier Dot et al. – Dot G, et al. <i>DentalSegmentator: robust open source deep learning-based CT and CBCT image segmentation.</i>
        Journal of Dentistry (2024), <a href="${DS_CREDIT.paperDoi}" target="_blank" rel="noopener">doi:10.1016/j.jdent.2024.105130</a>.
        Model weights: Dot G, Zenodo (2024), <a href="${DS_CREDIT.weightsDoi}" target="_blank" rel="noopener">doi:10.5281/zenodo.10829675</a>, licensed
        <a href="${DS_CREDIT.license}" target="_blank" rel="noopener">CC BY 4.0</a> – converted here to ONNX with half-precision weights for the browser${SERVICE_OFFERED ? '; the desktop AI service runs the original weights in nnU-Net' : ''}.
        Built on <b>nnU-Net</b> (Isensee F, et al. Nat Methods 2021;18(2):203-211, <a href="${DS_CREDIT.nnunetDoi}" target="_blank" rel="noopener">doi:10.1038/s41592-020-01008-z</a>),
        runs in the browser with ONNX Runtime Web. Also available for 3D Slicer as <a href="${DS_CREDIT.slicer}" target="_blank" rel="noopener">SlicerDentalSegmentator</a>.
        <br />For demonstration and educational purposes only – not for clinical use, diagnosis or treatment planning.
      </div>
      <div class="ai-credit small ai-teeth-only">
        <b>TotalSegmentator</b>, model for teeth, by Jakob Wasserthal et al. – Wasserthal J, Breit HC, Meyer MT, et al. <i>TotalSegmentator: robust segmentation of 104 anatomic
        structures in CT images.</i> Radiology: Artificial Intelligence (2023), <a href="${TEETH_CREDIT.paper}" target="_blank" rel="noopener">doi:10.1148/ryai.230024</a>.
        Model weights: <a href="${TEETH_CREDIT.project}" target="_blank" rel="noopener">github.com/wasserth/TotalSegmentator</a>, licensed
        <a href="${TEETH_CREDIT.license}" target="_blank" rel="noopener">Apache-2.0</a> – converted here to ONNX with half-precision weights for the browser.
        Trained by its authors on the <b>ToothFairy3</b> CBCT dataset (Bolelli F, et al. <a href="${TEETH_CREDIT.datasetPaper}" target="_blank" rel="noopener"><i>Segmenting Maxillofacial Structures in CBCT Volumes</i></a>, CVPR 2025; University of Modena and Reggio Emilia),
        a <a href="${TEETH_CREDIT.dataset}" target="_blank" rel="noopener">dataset</a> for non-commercial use
        (<a href="${TEETH_CREDIT.datasetLicense}" target="_blank" rel="noopener">CC BY-NC-SA</a>) – used here in a free, non-commercial app.
        Built on <b>nnU-Net</b> (Isensee F, et al. Nat Methods 2021;18(2):203-211, <a href="${DS_CREDIT.nnunetDoi}" target="_blank" rel="noopener">doi:10.1038/s41592-020-01008-z</a>),
        runs in the browser with ONNX Runtime Web.
        <br />For demonstration and educational purposes only – not for clinical use, diagnosis or treatment planning.
      </div>
      <footer>
        <span class="muted small" id="ai-foot"></span>
        <span class="row">
          <button id="ai-hide" class="hidden" title="Keep working while it runs">Run in background</button>
          <button id="ai-cancel" class="hidden danger">Cancel</button>
          <button id="ai-go" class="primary">Start</button>
        </span>
      </footer>
    </div>`;
  document.body.append(m);
  const $ = <T extends HTMLElement>(sel: string) => m.querySelector<T>(sel)!;
  const opt = () => ({
    model: (m.querySelector<HTMLInputElement>('input[name="ai-model"]:checked')?.value ?? 'dentalsegmentator') as AiModel,
    engine: (m.querySelector<HTMLInputElement>('input[name="ai-engine"]:checked')?.value ?? 'browser') as AiEngine,
    region: (m.querySelector<HTMLInputElement>('input[name="ai-region"]:checked')?.value ?? 'all') as 'all' | 'crop',
    step: Number(m.querySelector<HTMLInputElement>('input[name="ai-step"]:checked')?.value ?? 0.5),
    jaw: (m.querySelector<HTMLInputElement>('input[name="ai-jaw"]:checked')?.value ?? 'both') as AiJaw,
  });
  // the desktop AI service: looked for only when chosen (the browser may ask once to let the page
  // reach this computer's own service)
  let service: ServiceStatus | null = null;
  let probing = false;
  const desk = $<HTMLDivElement>('#ai-desktop');
  const checkService = async () => {
    probing = true;
    service = null;
    desk.className = 'ai-desktop small';
    desk.textContent = 'Looking for the desktop AI service…';
    updateEst();
    service = await probeService();
    // just started (e.g. after logging in): it loads PyTorch and checks the card first – wait for it
    for (let i = 0; service?.device === 'starting' && i < 60 && m.isConnected; i++) {
      desk.textContent = 'The desktop AI service is starting (loading PyTorch, checking the graphics card)…';
      await new Promise((r) => setTimeout(r, 2000));
      service = await probeService();
    }
    probing = false;
    if (service?.device === 'starting') {
      desk.className = 'ai-desktop small warn';
      desk.innerHTML = `The desktop AI service is still starting. <button class="ai-recheck">Check again</button>`;
      service = null;
    } else if (!service) {
      desk.className = 'ai-desktop small';
      desk.innerHTML = `The desktop AI service is started when you press <b>Start</b>, and closes itself when the segmentation is done – the
        graphics card is used only meanwhile. The browser asks once whether this page may open it (it may name it <i>Python</i>): allow it
        (tick <i>Always allow</i>). Not installed yet – or installed before it started this way: run the installer once (Windows, about 1–3 GB):
        <a href="${new URL('windows/Install-QDP-AI.cmd', document.baseURI).href}" download>Install-QDP-AI.cmd</a>. <button class="ai-recheck">Check again</button>`;
    } else if (!service.modelFound) {
      desk.className = 'ai-desktop small warn';
      desk.innerHTML = `The desktop AI service ${service.version} is running, but its model is missing – run the installer again. <button class="ai-recheck">Check again</button>`;
    } else {
      desk.className = `ai-desktop small ${service.device === 'cuda' ? 'ok' : 'warn'}`;
      const installer = `<a href="${new URL('windows/Install-QDP-AI.cmd', document.baseURI).href}" download>Install-QDP-AI.cmd</a>`;
      desk.innerHTML =
        service.device === 'cuda'
          ? `Connected – desktop AI service ${service.version} on <b>${escapeHtml(service.gpu ?? 'the graphics card')}</b> (CUDA)${service.busy ? ' · busy with another scan' : ''}`
          : service.gpuError
            ? `Connected – desktop AI service ${service.version}, but the graphics card <b>${escapeHtml(service.gpu ?? '')}</b> cannot run the model with the PyTorch installed
              (<span class="muted">${escapeHtml(service.gpuError)}</span>), so it runs on the <b>CPU</b> – slowly. Run the installer again (${installer}): it now installs a PyTorch build that runs on this card.
              <button class="ai-recheck">Check again</button>`
            : `Connected – desktop AI service ${service.version}, but on the <b>CPU</b> (no NVIDIA card found): the full model with mirrored passes takes long there – the browser on a graphics card is faster.`;
    }
    m.querySelector<HTMLButtonElement>('.ai-recheck')?.addEventListener('click', () => void checkService());
    updateEst();
  };
  const updateEst = () => {
    const o = opt();
    const single = o.model === 'totalsegmentator-teeth';
    const desktop = o.engine === 'desktop' && !single;
    m.querySelectorAll<HTMLElement>('.ai-jaws-only').forEach((el) => el.classList.toggle('hidden', single));
    m.querySelectorAll<HTMLElement>('.ai-teeth-only').forEach((el) => el.classList.toggle('hidden', !single));
    $('#ai-replaces').textContent = single
      ? hasTeeth
        ? 'The single teeth from the previous run are replaced; the jaws and nerves are kept.'
        : hasJaws
          ? 'The jaws and nerves already segmented are kept; the teeth become one segment each.'
          : ''
      : `${hasJaws ? 'The automatic jaws from the previous run are replaced (for one jaw: only that jaw’s).' : ''}${hasTeeth ? ' The single teeth are kept.' : ''}`;
    m.querySelectorAll<HTMLElement>('.ai-browser-only').forEach((el) => el.classList.toggle('hidden', desktop));
    desk.classList.toggle('hidden', !desktop);
    // (not running: Start starts it)
    $<HTMLButtonElement>('#ai-go').disabled = desktop && (probing || (!!service && !service.modelFound));
    if (single) {
      const t = teethTiles(app, o.region);
      const n = t.find + t.run[o.step === 1 ? 1 : 0];
      $('#ai-est').textContent = `About ${n} tiles to compute (${t.find} to find the teeth, then those around them) – roughly ${fmtTime(n * 0.7)}–${fmtTime(n * 3.5)} with a graphics card, ${fmtTime(n * 7)}–${fmtTime(n * 30)} on the CPU.`;
      return;
    }
    const n = countsFor(o.region, o.jaw)[desktop || o.step !== 1 ? 0 : 1];
    $('#ai-est').textContent = desktop
      ? `${n} tile${n === 1 ? '' : 's'} of ${TILE_MM} mm, each computed 8 times (mirrored) – with an NVIDIA card typically ${fmtTime(n * 1.5)}–${fmtTime(n * 6)}${service && service.device !== 'cuda' ? `, on the CPU ${fmtTime(n * 60)} or more` : ''}.`
      : `${n} tile${n === 1 ? '' : 's'} of ${TILE_MM} mm to compute – roughly ${fmtTime(n * 1)}–${fmtTime(n * 5)} with a graphics card, ${fmtTime(n * 10)}–${fmtTime(n * 40)} on the CPU.`;
  };
  m.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'ai-model') {
      try {
        localStorage.setItem(MODEL_KEY, t.value);
      } catch {
        /* not remembered */
      }
    }
    if (t.name === 'ai-engine') {
      try {
        localStorage.setItem(ENGINE_KEY, t.value);
      } catch {
        /* not remembered */
      }
      if (t.value === 'desktop' && !service && !probing) void checkService();
    }
    updateEst();
  });
  updateEst();
  if (engine === 'desktop') void checkService();
  // (its result replaces the box's classes: shown or hidden again for the engine chosen)
  void showGpu(m.querySelector<HTMLDivElement>('#ai-gpu')!).then(updateEst);

  const close = () => {
    if (running) {
      // keep running in the background
      m.classList.add('hidden');
      pill?.classList.remove('hidden');
      return;
    }
    m.remove();
    if (modal === m) modal = null;
    window.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !m.classList.contains('hidden')) {
      e.stopImmediatePropagation();
      close();
    }
  };
  window.addEventListener('keydown', onKey, true);
  m.addEventListener('pointerdown', (e) => {
    if (e.target === m) close();
  });
  $('.modal-close').onclick = close;
  $('#ai-hide').onclick = close;
  $<HTMLButtonElement>('#ai-go').onclick = () => {
    const o = opt();
    if (o.model === 'totalsegmentator-teeth') (o.engine = 'browser'), (o.jaw = 'both');
    // not running: Windows starts it (from this click – the browser allows opening it only from one);
    // found before, it may have closed itself since (after a segmentation): checked quickly
    if (o.engine === 'desktop') {
      if (!service) launchService();
      else void probeService(1500).then((s) => s || launchService());
    }
    start(app, hooks, m, o, () => {
      window.removeEventListener('keydown', onKey, true);
    });
  };
}

/**
 * Windows, in the browser, the model on the CPU or the integrated Intel graphics: at every such run, a
 * warning that stays for the whole run (also on the background pill, and in the result's message):
 * it is slow here, and the Windows app uses the laptop's NVIDIA / AMD card by itself. Returns what it
 * runs on ("the CPU", "the built-in Intel graphics"), or null when there is nothing to say.
 */
function remindWindowsApp(m: HTMLDivElement, device: string, gpu?: string): string | null {
  const el = m.querySelector<HTMLDivElement>('#ai-winapp');
  if (!el || IS_DESKTOP || !/Windows/.test(navigator.userAgent)) return null;
  const on = device !== 'webgpu' ? 'the CPU' : /intel/i.test(gpu ?? '') && !/arc|hpg/i.test(gpu ?? '') ? 'the built-in Intel graphics' : null;
  if (!on) return null;
  el.innerHTML = `<div class="ai-winapp-lead"><b>Slow: this segmentation runs on ${on}</b><span class="ai-winapp-left"></span></div>
    <div>The <b>Windows app</b> uses the laptop's <b>NVIDIA</b> or AMD graphics card by itself – the same segmentation runs many
      times faster there, with nothing to set up in Windows.</div>
    <a class="ai-winapp-dl" href="${RELEASES_PAGE}" target="_blank" rel="noopener">Download the Windows app</a>`;
  el.classList.remove('hidden');
  void latestWindowsApp().then((r) => {
    const a = el.querySelector<HTMLAnchorElement>('.ai-winapp-dl');
    if (r && a) a.href = r.url;
  });
  return on;
}

/** Which graphics card will run the model – with help when it is the slow integrated one. */
async function showGpu(el: HTMLDivElement) {
  const g = await findGpu();
  if (typeof g === 'string') {
    el.className = 'ai-gpu ai-browser-only small warn';
    el.innerHTML = `<b>No usable graphics card</b> (${g}) – the model runs on the CPU, which is much slower. Use a current Chrome or Edge.`;
  } else if (gpuBuffersTooSmall(g)) {
    el.className = 'ai-gpu ai-browser-only small warn';
    el.innerHTML = `Graphics card: <b>${g.label}</b> – too little memory for the model, it runs on the CPU (much slower).`;
  } else if (g.integrated) {
    el.className = 'ai-gpu ai-browser-only small warn';
    el.innerHTML = `Graphics card: <b>${g.label}</b> (integrated – slow). If this computer also has an <b>NVIDIA</b> or AMD
      graphics card, ${inEdge() ? 'Edge' : 'Chrome'} is not using it: on Windows the browser uses the card Windows assigns to it, whatever the page asks for.
      <details><summary>Run only this app on the NVIDIA card (many times faster)</summary>${dedicatedGpuHelp(new URL('./', document.baseURI).href)}</details>`;
  } else {
    el.className = 'ai-gpu ai-browser-only small ok';
    el.innerHTML = `Graphics card: <b>${g.label}</b>`;
  }
}

function start(app: App, hooks: AiHooks, m: HTMLDivElement, o: { model: AiModel; engine: AiEngine; region: 'all' | 'crop'; step: number; jaw: AiJaw }, onEnd: () => void) {
  const vol = app.vol!;
  const seg = app.seg;
  const $ = <T extends HTMLElement>(sel: string) => m.querySelector<T>(sel)!;
  $('.ai-setup').classList.add('hidden');
  $('.ai-run').classList.remove('hidden');
  $('#ai-go').classList.add('hidden');
  $('#ai-cancel').classList.remove('hidden');
  $('#ai-hide').classList.remove('hidden');
  const phase = $('#ai-phase'), fill = $('#ai-bar-fill'), detail = $('#ai-detail'), notes = $('#ai-notes'), foot = $('#ai-foot');

  // only the region (plus one voxel for interpolation) goes to the worker
  const r = regionBox(app, o.region, o.jaw);
  const i0 = [0, 1, 2].map((a) => Math.max(0, Math.floor(r.lo[a] / vol.spacing[a]) - 1));
  const i1 = [0, 1, 2].map((a) => Math.min(vol.dims[a] - 1, Math.ceil(r.hi[a] / vol.spacing[a]) + 1));
  const full = [0, 1, 2].map((a) => i1[a] - i0[a] + 1);
  // very large high-resolution regions: average 2×2×2 voxels (still finer than the model's grid)
  let f = 1;
  while ((full[0] * full[1] * full[2]) / (f + 1) ** 3 > 30e6 && (full[0] * full[1] * full[2]) / f ** 3 > 120e6 && Math.max(...vol.spacing) * (f + 1) <= 0.35) f++;
  const dims = full.map((n) => Math.max(1, Math.floor(n / f))) as [number, number, number];
  const data = new Int16Array(dims[0] * dims[1] * dims[2]);
  if (f === 1) {
    for (let k = 0; k < dims[2]; k++)
      for (let j = 0; j < dims[1]; j++) {
        const src = i0[0] + (i0[1] + j) * vol.nx + (i0[2] + k) * vol.nx * vol.ny;
        data.set(vol.data.subarray(src, src + dims[0]), (j + k * dims[1]) * dims[0]);
      }
  } else {
    const n = f * f * f;
    for (let k = 0, o = 0; k < dims[2]; k++)
      for (let j = 0; j < dims[1]; j++)
        for (let i = 0; i < dims[0]; i++, o++) {
          let acc = 0;
          for (let c = 0; c < f; c++)
            for (let b = 0; b < f; b++) {
              const row = i0[0] + i * f + (i0[1] + j * f + b) * vol.nx + (i0[2] + k * f + c) * vol.nx * vol.ny;
              for (let a = 0; a < f; a++) acc += vol.data[row + a];
            }
          data[o] = Math.round(acc / n);
        }
  }
  const spacing = vol.spacing.map((s) => s * f) as Vec3;
  const origin = [0, 1, 2].map((a) => (i0[a] + (f - 1) / 2) * vol.spacing[a]) as Vec3;
  const gridKey = JSON.stringify([seg.nx, seg.ny, seg.nz, seg.gs]);
  const t0 = performance.now();
  let tilesStart = 0;
  let stop = () => {};
  const end = () => {
    stop();
    running = null;
    pill?.remove();
    pill = null;
    onEnd();
  };
  const finish = (text: string, error = false) => {
    end();
    m.remove();
    if (modal === m) modal = null;
    hooks.setStatus(text, error);
  };
  running = {
    cancel: () => finish('Automatic segmentation cancelled.'),
  };
  $('#ai-cancel').onclick = () => running?.cancel();

  /** Windows, in the browser: the slow device it runs on (the warning stays the whole run) */
  let slowOn: string | null = null;
  // compact progress shown while the window is hidden
  pill = document.createElement('div');
  pill.className = 'ai-pill hidden';
  pill.title = 'Automatic segmentation – click to show';
  pill.onclick = () => {
    m.classList.remove('hidden');
    pill!.classList.add('hidden');
  };
  document.body.append(pill);
  const setProgress = (f: number, text: string, sub: string) => {
    fill.style.width = `${(f * 100).toFixed(1)}%`;
    phase.textContent = text;
    detail.textContent = sub;
    if (pill) pill.textContent = `AI segmentation · ${text}${slowOn ? ` · slow on ${slowOn} – much faster in the Windows app` : ''}`;
  };
  setProgress(0, 'Loading the model…', '');

  /** The labels on the app's grid: segments, nerve paths along the canals, the status. */
  const applyResult = (d: { cls: Uint8Array; margin: Uint8Array; counts: number[] }, where: string) => {
      if (app.vol !== vol || JSON.stringify([app.seg.nx, app.seg.ny, app.seg.nz, app.seg.gs]) !== gridKey) {
        finish('The scan changed while the automatic segmentation was running – please run it again.', true);
        return;
      }
      const secs = (performance.now() - t0) / 1000;
      if (o.model === 'totalsegmentator-teeth') {
        const slow = slowOn ? ` Slow on ${slowOn}: the Windows app uses the laptop's NVIDIA / AMD graphics card – many times faster.` : '';
        const teeth = app.applyTeethSegmentation({ cls: d.cls, margin: d.margin, counts: d.counts }, 'TotalSegmentator', () => {
          const n = (jaw: 'upper' | 'lower') => teeth.filter((g) => isToothClass(g.ai!.cls) && jawOfClass(g.ai!.cls) === jaw).length;
          const pulp = teeth.some((g) => g.ai!.cls === PULP_UPPER || g.ai!.cls === PULP_LOWER);
          hooks.setStatus(`TotalSegmentator: ${n('upper')} upper and ${n('lower')} lower teeth${pulp ? ' and their pulp (not of every upper tooth)' : ''} segmented in ${fmtTime(secs)} (${where}). Check their numbers and outlines.${slow}`);
        });
        finish(teeth.length ? 'Showing the automatic segmentation…' : 'TotalSegmentator found no teeth in this region.', !teeth.length);
        return;
      }
      // (the mandibular canals become nerve paths, and their segment is removed)
      const added = app.applyAiSegmentation({ cls: d.cls, margin: d.margin, counts: d.counts }, 'DentalSegmentator', o.jaw === 'both' ? null : JAW_CLASSES[o.jaw], (nerves) => {
        const segs = added.filter((g) => !(nerves.length && g.ai?.cls === 5)).map((g) => g.name.toLowerCase());
        const traced = nerves.length
          ? ` Nerve path${nerves.length > 1 ? 's' : ''} traced along the mandibular canal${nerves.length > 1 ? 's' : ''} (${nerves.join(' and ')}) – check ${nerves.length > 1 ? 'them' : 'it'} on the cross-sections.`
          : '';
        hooks.setStatus(
          added.length
            ? `DentalSegmentator: ${segs.join(', ')} segmented in ${fmtTime(secs)} (${where}).${traced} Check them before planning.${
                slowOn ? ` Slow on ${slowOn}: the Windows app uses the laptop's NVIDIA / AMD graphics card – many times faster.` : ''
              }`
            : 'DentalSegmentator found no jaw or teeth in this region.',
          !added.length,
        );
      });
      finish('Showing the automatic segmentation…');
  };

  if (o.engine === 'desktop') {
    // the full model on the desktop AI service
    const ac = new AbortController();
    stop = () => ac.abort();
    let tiles0 = 0, t1 = 0;
    // started by the Start click when it was not running: it answers within seconds, then loads
    // PyTorch and checks the graphics card
    setProgress(0, 'Starting the desktop AI service…', '');
    waitForService(
      (s) => setProgress(0, 'Starting the desktop AI service…', s ? 'loading PyTorch, checking the graphics card' : 'waiting for Windows to start it'),
      ac.signal,
    )
      .then((s) => {
        if (!s) {
          const installer = new URL('windows/Install-QDP-AI.cmd', document.baseURI).href;
          throw new Error(
            `the desktop AI service did not start. If the browser asked whether to open it (it may name it Python), allow it and try again. Otherwise install it, or update an older installation (which the app cannot start): run ${installer}`,
          );
        }
        if (!s.modelFound) throw new Error('the desktop AI service has no model – run the installer again');
        setProgress(0, 'Sending the scan to the desktop AI service…', `${(data.byteLength / 1e6).toFixed(0)} MB`);
        return segmentOnService(
          data,
          dims,
          spacing,
          vol.info.patientAffine,
          (p: ServiceProgress) => {
            if (p.total && p.done) {
              if (!t1) {
                t1 = performance.now();
                tiles0 = p.done;
              }
              const el = (performance.now() - t1) / 1000;
              const per = p.done > tiles0 ? el / (p.done - tiles0) : 0;
              const left = per * (p.total - p.done);
              setProgress(0.1 + (0.85 * p.done) / p.total, `Segmenting… ${Math.round((100 * p.done) / p.total)} %${per && p.done < p.total ? ` · about ${fmtTime(left)} left` : ''}`, `tile ${p.done} of ${p.total} · full model, 8 mirrored passes · desktop AI service`);
            } else setProgress(p.phase.startsWith('Finishing') ? 0.96 : 0.05, p.phase || 'Working…', 'desktop AI service');
          },
          ac.signal,
        );
      })
      .then((res) => {
        if (!running) return; // cancelled meanwhile
        setProgress(0.98, 'Finishing…', '');
        const lab = regionToLabels(res.cls, res.margin, dims, spacing, origin, { nx: seg.nx, ny: seg.ny, nz: seg.nz, gs: [...seg.gs] as Vec3 }, r.out ?? undefined);
        applyResult(lab, 'full model, desktop AI service');
      })
      .catch((e: Error) => {
        if (!running || e.name === 'AbortError') return;
        finish(`Automatic segmentation failed: ${e.message.includes('fetch') ? 'the desktop AI service stopped answering' : e.message}`, true);
      });
    foot.textContent = '';
    return;
  }

  // in this browser: a background worker with the web version of the model
  const worker = new Worker(new URL('./dsWorker.ts', import.meta.url), { type: 'module' });
  stop = () => worker.terminate();
  const msg: StartMsg = {
    type: 'start',
    model: o.model,
    modelBase: new URL(`models/${o.model}/`, document.baseURI).href,
    ortBase: new URL('ort/', document.baseURI).href,
    prefer: new URLSearchParams(location.search).get('ai') === 'cpu' ? 'wasm' : 'auto',
    input: {
      data,
      dims,
      spacing,
      origin,
      roiLo: r.lo,
      roiHi: r.hi,
      ...(r.out ? { outLo: r.out.lo, outHi: r.out.hi } : {}),
      patientAffine: vol.info.patientAffine,
      step: o.step,
      label: { nx: seg.nx, ny: seg.ny, nz: seg.nz, gs: [...seg.gs] as Vec3 },
    },
  };
  worker.onmessage = (e: MessageEvent<WorkerMsg>) => {
    const d = e.data;
    if (d.type === 'note') {
      const li = document.createElement('li');
      li.textContent = d.text;
      notes.append(li);
    } else if (d.type === 'progress') {
      if (d.phase === 'download') setProgress((0.1 * d.done) / d.total, `Loading the model… ${Math.round((100 * d.done) / d.total)} %`, `${(d.done / 1e6).toFixed(1)} of ${(d.total / 1e6).toFixed(1)} MB`);
      else if (d.phase === 'init') {
        slowOn = remindWindowsApp(m, d.device, d.gpu);
        pill?.classList.toggle('slow', !!slowOn);
        setProgress(0.1, 'Preparing the model…', d.device === 'webgpu' ? `graphics card: ${d.gpu ?? 'WebGPU'}` : 'CPU (WebAssembly)');
      }
      else if (d.phase === 'find') setProgress(0.1, 'Finding the teeth…', `part ${Math.min(d.done + 1, d.total)} of ${d.total} · ${d.device === 'webgpu' ? d.gpu ?? 'graphics card' : 'CPU'}`);
      else if (d.phase === 'run') {
        if (!tilesStart) tilesStart = performance.now();
        const el = (performance.now() - tilesStart) / 1000;
        const left = d.done ? (el / d.done) * (d.total - d.done) : 0;
        const leftEl = slowOn ? m.querySelector<HTMLElement>('.ai-winapp-left') : null;
        if (leftEl) leftEl.textContent = d.done >= 2 && d.done < d.total ? ` – about ${fmtTime(left)} left` : '';
        setProgress(
          0.1 + (0.88 * d.done) / d.total,
          `Segmenting… ${Math.round((100 * d.done) / d.total)} %${d.done >= 2 && d.done < d.total ? ` · about ${fmtTime(left)} left` : ''}`,
          `tile ${d.done} of ${d.total}${d.skipped ? ` (${d.skipped} empty)` : ''} · ${d.device === 'webgpu' ? d.gpu ?? 'graphics card' : 'CPU'}${d.msPerTile ? ` · ${(d.msPerTile / 1000).toFixed(1)} s per tile` : ''}`,
        );
      } else if (d.phase === 'finish') setProgress(0.99, 'Finishing…', '');
    } else if (d.type === 'done') {
      applyResult(d, d.device === 'webgpu' ? 'graphics card' : 'CPU');
    } else if (d.type === 'error') {
      finish(`Automatic segmentation failed: ${d.message}`, true);
    }
  };
  worker.onerror = (e) => {
    e.preventDefault();
    finish(`Automatic segmentation failed: ${e.message || 'the worker could not start'}`, true);
  };
  foot.textContent = '';
  worker.postMessage(msg, [data.buffer]);
}
