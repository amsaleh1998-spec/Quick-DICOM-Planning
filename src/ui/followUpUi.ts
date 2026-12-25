// Adding another CBCT of the patient: where it comes from, which jaw to align on (maxilla to maxilla
// or mandible to mandible), and the alignment window – the automatic position to check on three slices
// with both scans laid over each other, corrected by hand where needed.

import { Affine, applyV, axisAngle, compose, fromRot, invert, rotV } from '../affine';
import { CbctFit, Greys, Jaw, greyAt, isSureCbct, sawJaw } from '../cbctAlign';
import { JawAlignInput, JawLabels, Prepared, biteOf, prepare } from '../cbctJaw';
import { StudyGroup, loadDicomFiles } from '../dicom';
import { formatDicomDate, formatPatientName } from '../dicomMeta';
import { Vec3, add, cross, dot, scale, sub } from '../math';
import { readProject } from '../project';
import { samplePlane } from '../render';
import { AlignedOn, FollowUp, cropThrough, dicomDay, sinceText, toBaseGrey } from '../timeline';
import type { Volume } from '../volume';
import { isZipFile, zipEntriesAsFiles } from '../zip';
import { choosePatient } from './patientChooser';
import { $, app, escapeHtml as esc, hideLoading, setStatus, showLoading } from './shell';

const filesInput = $<HTMLInputElement>('tl-files');
const folderInput = $<HTMLInputElement>('tl-folder');
const JAW_NAME: Record<Jaw, string> = { upper: 'maxilla', lower: 'mandible' };
const pause = () => new Promise((r) => setTimeout(r, 0));

/** A dialog; Esc and × close it (`onClose` then). */
function dialog(cls: string, html: string, onClose: () => void): { root: HTMLDivElement; close: () => void } {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true" aria-labelledby="fu-title">${html}</div>`;
  const close = () => {
    window.removeEventListener('keydown', onKey, true);
    root.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    onClose();
  };
  window.addEventListener('keydown', onKey, true);
  document.body.append(root);
  root.querySelector<HTMLButtonElement>('.modal-close')!.onclick = () => (close(), onClose());
  return { root, close };
}
const head = (title: string) => `<header><h2 id="fu-title">${title}</h2><button class="modal-close" title="Cancel (Esc)">×</button></header>`;

// ---- where from ------------------------------------------------------------------------------------

export function openAddFollowUp() {
  const { root, close } = dialog(
    'follow-up',
    `${head('Add a CBCT of this patient')}
    <p class="intro">Another scan of ${esc(formatPatientName(app.vol?.info.patientName) || 'the same patient')}, taken later or earlier. It is aligned on the open one; the plan stays as it is.</p>
    <div class="ds-pick">
      <button class="primary fu-files">DICOM files, ZIP or project…</button>
      <button class="fu-folder">Folder…</button>
    </div>`,
    () => {},
  );
  const pick = (input: HTMLInputElement) => () => (close(), input.click());
  root.querySelector<HTMLButtonElement>('.fu-files')!.onclick = pick(filesInput);
  root.querySelector<HTMLButtonElement>('.fu-folder')!.onclick = pick(folderInput);
  root.querySelector<HTMLButtonElement>('.fu-files')!.focus();
}

/** Several dates in the files: which to add (their indices). */
function chooseStudies(list: StudyGroup[]): Promise<number[]> {
  const open = app.times.points().map((p) => p.vol.info.studyDate ?? '');
  return new Promise((resolve) => {
    const { root, close } = dialog(
      'follow-up',
      `${head(`CBCTs from ${list.length} dates`)}
      <p class="intro">Choose the ones to add. They are aligned one after the other.</p>
      <ul class="fu-studies">${list
        .map((s, i) => {
          const has = !!s.studyDate && open.includes(s.studyDate);
          return `<li><label class="check"><input type="checkbox" data-i="${i}" ${has ? '' : 'checked'} /><span><b>${s.studyDate ? esc(formatDicomDate(s.studyDate)) : 'No date'}</b> <span class="muted">${esc(s.description || 'Scan')} · ${s.slices} images${has ? ' · already open' : ''}</span></span></label></li>`;
        })
        .join('')}</ul>
      <footer><button class="fu-cancel">Cancel</button><span class="grow"></span><button class="primary fu-go">Add</button></footer>`,
      () => resolve([]),
    );
    const done = (v: number[]) => (close(), resolve(v));
    root.querySelector<HTMLButtonElement>('.fu-cancel')!.onclick = () => done([]);
    root.querySelector<HTMLButtonElement>('.fu-go')!.onclick = () => done([...root.querySelectorAll<HTMLInputElement>('input:checked')].map((b) => Number(b.dataset.i)));
  });
}

/** Read a CBCT (DICOM files, a folder's files, a ZIP or a project) and add it – the open case stays. */
export async function addFollowUpFiles(files: File[]) {
  const base = app.vol;
  if (!base || !files.length) return;
  let queue: number[] | null = null; // (dates still to add, when the files hold several)
  let patient: number | null | undefined;
  try {
    if (files.length === 1 && (await isZipFile(files[0]))) {
      showLoading('Unpacking…', 0);
      const entries = await zipEntriesAsFiles(files[0]);
      if (entries.some((f) => f.name === 'project.json')) {
        const { volume } = await readProject(files[0]);
        hideLoading();
        await addFollowUp(volume);
        return;
      }
      files = entries;
    }
    do {
      showLoading('Reading the CBCT…', 0);
      const vol = await loadDicomFiles(files, (stage, f) => showLoading(`${stage}…`, f), {
        choosePatient: async (patients) => {
          if (patient === undefined) patient = await choosePatient(patients);
          if (patient !== null) showLoading('Reading the CBCT…', 1);
          return patient;
        },
        chooseStudy: async (studies) => {
          hideLoading();
          queue ??= await chooseStudies(studies);
          const k = queue.shift();
          if (k === undefined) return null;
          showLoading('Reading the CBCT…', 1);
          return k;
        },
      });
      hideLoading();
      if (app.vol !== base) return; // another case was opened meanwhile
      const more = (queue as number[] | null)?.length ?? 0;
      if (!(await addFollowUp(vol, more))) break;
    } while ((queue as number[] | null)?.length);
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    console.error(e);
    const mem = e instanceof RangeError ? 'There is not enough memory for another CBCT of this size.' : (e as Error).message;
    setStatus(`The CBCT was not added: ${mem}`, true);
  } finally {
    hideLoading();
  }
}

// ---- which jaw ---------------------------------------------------------------------------------------

/** What does not match between the open CBCT and the new one (another patient? the same scan?). */
function doubts(vol: Volume): string[] {
  const a = app.vol!.info, b = vol.info;
  const out: string[] = [];
  const norm = (s?: string) => (s ?? '').replace(/[\^,\s]+/g, ' ').trim().toUpperCase();
  const differ = (x?: string, y?: string) => !!norm(x) && !!norm(y) && norm(x) !== norm(y);
  // (machines write dates as 19720101, 1972/01/01 or 1972.01.01)
  const day = (s?: string) => (s ?? '').replace(/\D/g, '');
  const born = !!day(a.birthDate) && !!day(b.birthDate);
  const name = differ(a.patientName, b.patientName), birth = born && day(a.birthDate) !== day(b.birthDate);
  // (each machine and practice numbers its patients its own way: another ID alone says nothing)
  if (name || birth) {
    const what = [
      name ? `the name (${formatPatientName(b.patientName)} – open: ${formatPatientName(a.patientName)})` : '',
      differ(a.patientId, b.patientId) ? `the patient ID (${b.patientId} – open: ${a.patientId})` : '',
      birth ? `the date of birth (${formatDicomDate(b.birthDate)} – open: ${formatDicomDate(a.birthDate)})` : '',
    ].filter(Boolean);
    out.push(`Is this the same patient? Different: ${what.join(', ')}.${born && !birth ? ' The date of birth is the same.' : ''}`);
  }
  for (const p of app.times.points()) {
    const v = p.vol;
    if (v.data.length !== vol.data.length || v.nx !== vol.nx || v.ny !== vol.ny) continue;
    let same = true;
    for (let i = 0; same && i < v.data.length; i += 997) same = v.data[i] === vol.data[i];
    if (same) {
      out.push(`This is the same scan as ${p.label}.`);
      break;
    }
  }
  return out;
}

const ARCH = (up: boolean) =>
  `<svg viewBox="0 0 74 46" aria-hidden="true"><g transform="${up ? '' : 'translate(0 46) scale(1 -1)'}" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="M7 6c8-4 52-4 60 0l-3 14H10z" fill="currentColor" fill-opacity=".16" stroke-width="1.4"/>${[13, 22, 31, 43, 52, 61].map((x, i) => `<path d="M${x - 4} 20h8l-1 ${i > 1 && i < 4 ? 14 : 11}q-3 3-6 0z" fill="currentColor" fill-opacity=".85" stroke="none"/>`).join('')}</g></svg>`;

/** Ask on which jaw to align. Null: cancelled. */
function askJaw(vol: Volume): Promise<Jaw | 'hand' | null> {
  const a = app.vol!.info.studyDate, b = vol.info.studyDate;
  const da = dicomDay(a), db = dicomDay(b);
  const since = da !== null && db !== null && da !== db ? ` <span class="muted">(${esc(sinceText(da, db))})</span>` : '';
  const warn = doubts(vol);
  return new Promise((resolve) => {
    const { root, close } = dialog(
      'follow-up',
      `${head('Which jaw should match?')}
      <div class="fu-dates"><span class="muted">Open CBCT</span><span>${esc(formatDicomDate(a) || app.vol!.info.seriesDescription || 'no date')}</span>
        <span class="muted">New CBCT</span><span>${esc(formatDicomDate(b) || vol.info.seriesDescription || 'no date')}${since}</span></div>
      ${warn.map((w) => `<p class="fu-warn" role="alert">${esc(w)}</p>`).join('')}
      <p class="intro">The mouth is never open by exactly the same amount in two scans, so only one jaw can match everywhere. Choose the one you want to compare.</p>
      <div class="fu-jaws">
        <button data-how="upper">${ARCH(true)}<b>Maxilla to maxilla</b><span>For the upper jaw, the sinus, the upper teeth</span></button>
        <button data-how="lower">${ARCH(false)}<b>Mandible to mandible</b><span>For the lower jaw and the lower teeth</span></button>
      </div>
      <footer><button class="fu-cancel">Cancel</button><span class="grow"></span><button data-how="hand">Align by hand…</button></footer>`,
      () => resolve(null),
    );
    const done = (v: Jaw | 'hand' | null) => (close(), resolve(v));
    root.querySelector<HTMLButtonElement>('.fu-cancel')!.onclick = () => done(null);
    root.querySelectorAll<HTMLButtonElement>('[data-how]').forEach((x) => (x.onclick = () => done(x.dataset.how as Jaw | 'hand')));
    root.querySelector<HTMLButtonElement>('[data-how]')!.focus();
  });
}

async function addFollowUp(vol: Volume, more = 0): Promise<boolean> {
  const how = await askJaw(vol);
  if (!how) return false;
  const r = await alignWindow(vol, how, null, more);
  if (!r) return false;
  const f = app.times.add({ name: null, vol, ...r });
  app.times.shownId = f.id;
  app.changed();
  const p = app.times.shownPoint()!;
  setStatus(`${p.label} added – [ and ] switch between the ${app.times.points().length} CBCTs while you look at the slices.`);
  return true;
}

/** Correct a follow-up's alignment. */
export async function alignAgain(id: number) {
  const f = app.times.byId(id);
  if (!f) return;
  const r = await alignWindow(f.vol, f.on, f, 0);
  if (r && app.times.byId(id)) {
    app.times.update(id, r);
    setStatus(`${app.times.points().find((p) => p.id === id)?.label}: the new alignment is kept.`);
  }
}

/** The demo's two made-up follow-ups, added like real ones (the second aligned as the first was). */
export async function addDemoFollowUps() {
  const base = app.vol;
  if (!base) return;
  const { DEMO_FOLLOW_UPS, demoFollowUp } = await import('../demoFollowUp');
  for (const [i, f] of DEMO_FOLLOW_UPS.entries()) {
    showLoading(`Making the demo follow-up ${i + 1} of ${DEMO_FOLLOW_UPS.length}…`, 0);
    await pause();
    const { vol } = demoFollowUp(base, f, f.text);
    hideLoading();
    if (app.vol !== base || !(await addFollowUp(vol, DEMO_FOLLOW_UPS.length - 1 - i))) return;
  }
}

// ---- the alignment window --------------------------------------------------------------------------

type Result = Pick<FollowUp, 'T' | 'on' | 'sure' | 'gain' | 'offset'>;

const prepared = new WeakMap<Volume, Prepared>();
const ready = (v: Volume) => {
  let p = prepared.get(v);
  if (!p) prepared.set(v, (p = prepare(v)));
  return p;
};
/** Without the volume object: what the worker needs. */
const slim = (p: Prepared): Pick<Prepared, 'grid' | 'grey'> => ({ grid: p.grid, grey: p.grey });

function runWorker(input: JawAlignInput, progress: (f: number) => void, signal: AbortSignal): Promise<CbctFit | null> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../cbctAlignWorker.ts', import.meta.url), { type: 'module' });
    signal.addEventListener('abort', () => (w.terminate(), reject(new Error('cancelled'))), { once: true });
    w.onmessage = (e: MessageEvent<{ progress?: number; result?: CbctFit | null; error?: string }>) => {
      if (e.data.progress !== undefined) return progress(e.data.progress);
      w.terminate();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.result ?? null);
    };
    w.onerror = (e) => (e.preventDefault(), w.terminate(), reject(new Error(e.message || 'The alignment could not be computed.')));
    w.postMessage(input);
  });
}

/** What the two scans look like laid over each other: the open one warm, the new one cool, grey where they agree. */
const WARM = '#ffa040', COOL = '#40a0ff';

type Show = 'both' | 'open' | 'new';
type Tool = 'move' | 'turn';

/** Three slices with both scans; resolves to the position kept, or null (cancelled). */
function alignWindow(vol: Volume, how: AlignedOn, current: FollowUp | null, more: number): Promise<Result | null> {
  const base = app.vol!;
  const F = app.frame;
  return new Promise((resolve) => {
    const abort = new AbortController();
    let run: AbortController | null = null;
    const finish = (r: Result | null) => {
      abort.abort();
      run?.abort();
      observer.disconnect();
      window.removeEventListener('keydown', onKey, true);
      close();
      resolve(r);
    };
    const { root, close } = dialog(
      'scan-align fu-window',
      `<header><h2 id="fu-title">Align the CBCT${vol.info.studyDate ? ` of ${esc(formatDicomDate(vol.info.studyDate))}` : ''}</h2>
        <div class="sa-tabs" role="group" aria-label="Align automatically on"><span class="muted small">Automatic</span>
          <button data-jaw="upper" title="Align automatically, maxilla to maxilla">Maxilla</button>
          <button data-jaw="lower" title="Align automatically, mandible to mandible">Mandible</button>
        </div>
        <button class="modal-close" title="Cancel (Esc)">×</button></header>
      <div class="sa-bar">
        <span class="seg" role="group" aria-label="Show">
          <button data-show="both" title="Both laid over each other">Both</button><button data-show="open" title="The open CBCT only ( [ )">Open CBCT</button><button data-show="new" title="The new CBCT only ( ] )">New CBCT</button></span>
        <span class="fu-legend muted small"><i style="background:${WARM}"></i>open only <i style="background:${COOL}"></i>new only <i style="background:#c8c8cc"></i>both agree</span>
        <span class="grow"></span>
        <span class="seg" role="group" aria-label="Dragging">
          <button data-tool="move" title="Drag moves the new CBCT">Move</button><button data-tool="turn" title="Drag turns the new CBCT around the crosshair (or hold Shift)">Turn</button></span>
        <button id="fu-undo" title="Undo the last change of the position (Ctrl+Z)">Undo</button>
        <span class="muted small" title="Start from the position you see and bring it exactly onto a jaw">Fine-tune</span>
        <span class="seg" role="group" aria-label="Fine-tune from the position you see">
          <button data-fine="upper" title="Start from the position you see and bring it exactly onto the maxilla">maxilla</button><button data-fine="lower" title="Start from the position you see and bring it exactly onto the mandible">mandible</button></span>
      </div>
      <div class="fu-stage">
        <div class="fu-panes">${['Axial', 'Coronal', 'Sagittal'].map((t) => `<div class="fu-pane"><canvas></canvas><canvas></canvas><span class="mv-title">${t}</span></div>`).join('')}</div>
        <div class="fu-busy hidden"><div class="fu-busy-text" role="status"></div><div class="bar"><div></div></div><button class="fu-stop">Stop – align by hand</button></div>
      </div>
      <p class="sa-help fu-help muted">Drag in a slice to move the new CBCT, <kbd>Shift</kbd>+drag to turn it · arrow keys 0.1 mm (<kbd>Shift</kbd> 1 mm) · click sets the crosshair · wheel scrolls, <kbd>Ctrl</kbd>+wheel zooms, right-drag pans · <kbd>[</kbd> <kbd>]</kbd> show one or the other.</p>
      <footer><span id="fu-result" role="status"></span><button id="fu-cancel">Cancel</button><button id="fu-keep" class="primary">${current ? 'Keep this position' : more ? 'Add and go on' : 'Add to the timeline'}</button></footer>`,
      () => finish(null),
    );
    const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;

    // ---- state ----
    let P: { base: Prepared; other: Prepared } | null = null;
    let jaw: Jaw | null = how === 'hand' ? null : how;
    let T: Affine = current?.T ?? fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], sub(base.center, vol.center));
    let grey = current ? { gain: current.gain, offset: current.offset } : { gain: 1, offset: 0 };
    let on: AlignedOn = current?.on ?? 'hand';
    let sure = current?.sure ?? true;
    let text = '', warn = false;
    let bite = 0, biteEdited = false;
    let show: Show = 'both', tool: Tool = 'move';
    let X: Vec3 = app.vol!.extent.every((e, a) => app.X[a] >= 0 && app.X[a] <= e) ? [...app.X] : base.center;
    type Pos = { T: Affine; on: AlignedOn; sure: boolean; text: string; warn: boolean; grey: typeof grey };
    const past: Pos[] = [];
    const remember = () => past.push({ T, on, sure, text, warn, grey });
    const labels: JawLabels | null = app.seg.ai;

    // ---- panes ----
    const panes = [...root.querySelectorAll<HTMLElement>('.fu-pane')].map((el, i) => {
      const [img, ov] = el.querySelectorAll('canvas');
      // right on screen, down on screen, towards the viewer
      const u: Vec3 = i === 2 ? F[1] : F[0];
      const v: Vec3 = i === 0 ? F[1] : scale(F[2], -1);
      return { el, img, ov, u, v, n: cross(u, v), mm: 0, pan: [0, 0] as [number, number], i };
    });
    type Pane = (typeof panes)[number];
    let last: Pane = panes[0];
    const size = (p: Pane) => [Math.max(1, p.el.clientWidth), Math.max(1, p.el.clientHeight)];
    /** the world point in the middle of a pane: the crosshair's plane, panned */
    const middle = (p: Pane): Vec3 => add(add(add(base.center, scale(p.n, dot(sub(X, base.center), p.n))), scale(p.u, p.pan[0])), scale(p.v, p.pan[1]));
    const toWorld = (p: Pane, x: number, y: number): Vec3 => {
      const [w, h] = size(p);
      return add(add(middle(p), scale(p.u, (x - w / 2) * p.mm)), scale(p.v, (y - h / 2) * p.mm));
    };
    const toPane = (p: Pane, w: Vec3): [number, number] => {
      const d = sub(w, middle(p));
      const [W, H] = size(p);
      return [W / 2 + dot(d, p.u) / p.mm, H / 2 + dot(d, p.v) / p.mm];
    };
    let queued = false;
    const draw = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (!root.isConnected) return;
        for (const p of panes) drawPane(p);
      });
    };
    const byte = (x: number) => Math.max(0, Math.min(255, ((x - app.wl.center) / app.wl.width + 0.5) * 255));
    function drawPane(p: Pane) {
      const [w, h] = size(p);
      if (!p.mm) p.mm = Math.max(Math.abs(dot(base.extent, p.u)) / w, Math.abs(dot(base.extent, p.v)) / h) * 1.04;
      const k = Math.min(1.5, window.devicePixelRatio || 1);
      const W = Math.round(w * k), H = Math.round(h * k);
      if (p.img.width !== W || p.img.height !== H) (p.img.width = W), (p.img.height = H);
      const s = p.mm / k;
      const p0 = toWorld(p, 0.5 / k, 0.5 / k);
      const du = scale(p.u, s), dv = scale(p.v, s);
      const a = new Float32Array(W * H), b = new Float32Array(W * H);
      const crop = app.cropSpec();
      if (show !== 'new') samplePlane(base, a, W, H, p0, du, dv, crop, null, base.min);
      if (show !== 'open') {
        const M = invert(T);
        samplePlane(vol, b, W, H, applyV(M, p0), rotV(M, du), rotV(M, dv), cropThrough(M, null), null, vol.min);
        toBaseGrey(grey, b);
      }
      const ctx = p.img.getContext('2d')!;
      const im = ctx.createImageData(W, H);
      const d = im.data;
      for (let i = 0, o = 0; i < a.length; i++, o += 4) {
        if (show === 'both') {
          const x = byte(a[i]), y = byte(b[i]);
          d[o] = 0.8 * x + 0.2 * y;
          d[o + 1] = 0.5 * (x + y);
          d[o + 2] = 0.2 * x + 0.8 * y;
        } else d[o] = d[o + 1] = d[o + 2] = byte(show === 'open' ? a[i] : b[i]);
        d[o + 3] = 255;
      }
      ctx.putImageData(im, 0, 0);
      const dpr = window.devicePixelRatio || 1;
      if (p.ov.width !== Math.round(w * dpr) || p.ov.height !== Math.round(h * dpr)) (p.ov.width = Math.round(w * dpr)), (p.ov.height = Math.round(h * dpr));
      const o = p.ov.getContext('2d')!;
      o.setTransform(dpr, 0, 0, dpr, 0, 0);
      o.clearRect(0, 0, w, h);
      const [cx, cy] = toPane(p, X);
      o.strokeStyle = 'rgba(255,255,255,0.45)';
      o.lineWidth = 1;
      o.beginPath();
      for (const [x1, y1, x2, y2] of [[0, cy, cx - 12, cy], [cx + 12, cy, w, cy], [cx, 0, cx, cy - 12], [cx, cy + 12, cx, h]]) o.moveTo(x1, y1), o.lineTo(x2, y2);
      o.stroke();
      const by = biteY(p);
      if (by !== null) {
        o.setLineDash([7, 5]);
        o.strokeStyle = '#ffe14d';
        o.lineWidth = 1.5;
        o.beginPath();
        o.moveTo(0, by);
        o.lineTo(w, by);
        o.stroke();
        o.setLineDash([]);
        o.font = '11px system-ui, sans-serif';
        o.fillStyle = '#ffe14d';
        o.shadowColor = '#000';
        o.shadowBlur = 3;
        o.fillText('bite – drag it between the teeth', 8, by - 6);
        o.shadowBlur = 0;
      }
    }
    /** Where the line between the jaws is (coronal and sagittal), when the alignment goes by it. */
    const biteY = (p: Pane): number | null => {
      if (!P || labels || p.i === 0 || !jaw) return null;
      return toPane(p, add(X, scale(F[2], bite - dot(X, F[2]))))[1];
    };

    // ---- the position ----
    const say = (t: string, w = false) => {
      text = t;
      warn = w;
      refresh();
    };
    function refresh() {
      root.querySelectorAll<HTMLButtonElement>('[data-jaw]').forEach((b) => b.classList.toggle('active', b.dataset.jaw === jaw));
      root.querySelectorAll<HTMLButtonElement>('[data-show]').forEach((b) => b.classList.toggle('active', b.dataset.show === show));
      root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
      for (const p of panes) p.el.classList.toggle('turn', tool === 'turn');
      q<HTMLButtonElement>('#fu-undo').disabled = !past.length;
      const r = q('#fu-result');
      r.textContent = text;
      r.classList.toggle('warn', warn);
      draw();
    }
    const byHand = (M: Affine) => {
      T = compose(M, T);
      on = 'hand';
      sure = true;
      text = 'Moved by hand. “Fine-tune” brings it exactly onto a jaw.';
      warn = false;
      refresh();
    };
    const turned = (axis: Vec3, angle: number): Affine =>
      compose(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], X), compose(fromRot(axisAngle(axis, angle)), fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], scale(X, -1))));

    const busy = (t: string | null, f = 0) => {
      const b = q('.fu-busy');
      b.classList.toggle('hidden', t === null);
      if (t === null) return;
      q('.fu-busy-text').textContent = t;
      q<HTMLElement>('.fu-busy .bar > div').style.width = `${Math.round(f * 100)}%`;
    };
    async function make() {
      if (P) return P;
      busy('Preparing the scans…');
      await new Promise((r) => setTimeout(r, 30));
      const b = ready(base);
      await pause();
      P = { base: b, other: ready(vol) };
      if (!biteEdited) bite = biteOf(b, F);
      return P;
    }
    async function align(on2: Jaw, start: Affine | null) {
      run?.abort();
      const my = (run = new AbortController());
      jaw = on2;
      refresh();
      try {
        const p = await make();
        if (my.signal.aborted || abort.signal.aborted) return;
        const what = start ? `Fine-tuning on the ${JAW_NAME[on2]}…` : `Finding the ${JAW_NAME[on2]} of the open CBCT in the new one…`;
        busy(what);
        const ai = labels && { nx: labels.nx, ny: labels.ny, nz: labels.nz, gs: labels.gs, cls: labels.cls, toWorld: labels.toWorld };
        const r = await runWorker({ base: slim(p.base), other: slim(p.other), frame: F, jaw: on2, labels: ai, bite: ai ? undefined : bite, start: start ?? undefined }, (f) => busy(what, f), my.signal);
        busy(null);
        const other: Jaw = on2 === 'upper' ? 'lower' : 'upper';
        // (a small field of view often shows one jaw only)
        if (!r || (!start && !sawJaw(r))) return say(`Too little of the ${JAW_NAME[on2]} is in both scans to align on it – one of them may show the ${JAW_NAME[other]} only. Try the ${JAW_NAME[other]}, or move the new CBCT by hand and press “Fine-tune”.`, true);
        // (a place where hardly any bone meets bone is no place: the new CBCT stays where it was)
        if (!start && r.within05 < 0.2 && r.median > 1)
          return say(`No match found on the ${JAW_NAME[on2]} – one of the scans may show too little of it${labels ? '' : ', or the bite line is not between the teeth'}. The new CBCT was left where it was. Try the ${JAW_NAME[other]}, or move it by hand and press “Fine-tune”.`, true);
        remember();
        T = r.T;
        grey = { gain: r.gain, offset: r.offset };
        on = on2;
        sure = isSureCbct(r);
        // (the crosshair into the jaw, so the slices show what was aligned)
        if (!start && !ai) {
          const h = Math.max(2, Math.min(dot(base.extent, F[2]) - 2, bite + (on2 === 'upper' ? 14 : -14)));
          X = add(X, scale(F[2], h - dot(X, F[2])));
        }
        const pc = Math.round(100 * r.within05);
        say(
          sure
            ? `${on2 === 'upper' ? 'Maxilla on maxilla' : 'Mandible on mandible'}: ${pc} % of its bone surface lies within 0.5 mm${pc < 70 ? ' (usual for two different machines, or with metal in the mouth)' : ''}. Scroll through the slices to check it.`
            : `Not sure about this one: only ${pc} % of the ${JAW_NAME[on2]}'s bone surface lies within 0.5 mm. Check it closely${labels ? '' : ', correct the bite line if it is not between the teeth'}, try the other jaw, or move it by hand and press “Fine-tune”.`,
          !sure,
        );
      } catch (e) {
        if (my.signal.aborted || abort.signal.aborted) return;
        busy(null);
        say((e as Error).message, true);
      }
    }
    q('.fu-stop').onclick = () => {
      run?.abort();
      busy(null);
      on = 'hand';
      say('Move the new CBCT near its place, then press “Fine-tune”.');
    };

    // ---- controls ----
    root.querySelectorAll<HTMLButtonElement>('[data-jaw]').forEach((b) => (b.onclick = () => void align(b.dataset.jaw as Jaw, null)));
    root.querySelectorAll<HTMLButtonElement>('[data-show]').forEach((b) => (b.onclick = () => ((show = b.dataset.show as Show), refresh())));
    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => (b.onclick = () => ((tool = b.dataset.tool as Tool), refresh())));
    root.querySelectorAll<HTMLButtonElement>('[data-fine]').forEach((b) => (b.onclick = () => void align(b.dataset.fine as Jaw, T)));
    const undo = () => {
      const p = past.pop();
      if (p) ({ T, on, sure, text, warn, grey } = p), refresh();
    };
    q('#fu-undo').onclick = undo;
    q('#fu-cancel').onclick = () => finish(null);
    q('#fu-keep').onclick = () => {
      const greyNow = on === 'hand' && P ? greyAt(P.base.grid, P.other.grid, P.base.grey as Greys, P.other.grey as Greys, T) : grey;
      finish({ T, on, sure, ...greyNow });
    };

    const onKey = (e: KeyboardEvent) => {
      if (!q('.fu-busy').classList.contains('hidden')) return;
      const k = e.key;
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
      if (arrow) {
        const mm = e.shiftKey ? 1 : 0.1;
        if (!e.repeat) remember();
        byHand(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], add(scale(last.u, arrow[0] * mm), scale(last.v, arrow[1] * mm))));
      } else if (k === '[' || (e.code === 'BracketLeft' && !e.altKey)) (show = 'open'), refresh();
      else if (k === ']' || (e.code === 'BracketRight' && !e.altKey)) (show = 'new'), refresh();
      else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) undo();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);

    for (const p of panes) {
      const at = (e: MouseEvent): [number, number] => {
        const r = p.el.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
      };
      let drag: { kind: 'move' | 'turn' | 'pan' | 'bite'; from: [number, number]; x: number; y: number; moved: boolean } | null = null;
      p.el.addEventListener('contextmenu', (e) => e.preventDefault());
      p.el.addEventListener('pointerdown', (e) => {
        last = p;
        p.el.setPointerCapture(e.pointerId);
        const [x, y] = at(e);
        const by = biteY(p);
        drag = { kind: e.button ? 'pan' : by !== null && Math.abs(y - by) < 6 ? 'bite' : tool === 'turn' || e.shiftKey ? 'turn' : 'move', from: [x, y], x, y, moved: false };
      });
      p.el.addEventListener('pointermove', (e) => {
        const [x, y] = at(e);
        if (!drag) {
          last = p;
          const by = biteY(p);
          p.el.style.cursor = by !== null && Math.abs(y - by) < 6 ? 'ns-resize' : '';
          return;
        }
        if (!drag.moved) {
          if (Math.hypot(x - drag.from[0], y - drag.from[1]) < 3) return;
          drag.moved = true;
          if (drag.kind === 'move' || drag.kind === 'turn') remember();
        }
        const dx = (x - drag.x) * p.mm, dy = (y - drag.y) * p.mm;
        if (drag.kind === 'pan') {
          p.pan = [p.pan[0] - dx, p.pan[1] - dy];
          draw();
        } else if (drag.kind === 'bite') {
          bite -= dy;
          biteEdited = true;
          draw();
        } else if (drag.kind === 'move') byHand(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], add(scale(p.u, dx), scale(p.v, dy))));
        else {
          const [cx, cy] = toPane(p, X);
          const a = Math.atan2(y - cy, x - cx) - Math.atan2(drag.y - cy, drag.x - cx);
          byHand(turned(p.n, Math.atan2(Math.sin(a), Math.cos(a))));
        }
        drag.x = x;
        drag.y = y;
      });
      const up = () => {
        const d = drag;
        drag = null;
        if (!d) return;
        if (!d.moved && d.kind !== 'pan') {
          X = toWorld(p, d.x, d.y);
          draw();
        } else if (d.kind === 'bite' && d.moved && jaw) void align(jaw, null);
      };
      p.el.addEventListener('pointerup', up);
      p.el.addEventListener('pointercancel', () => (drag = null));
      p.el.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.ctrlKey) {
            // around the pointer
            const [x, y] = at(e);
            const [w, h] = size(p);
            const f = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.004);
            const mm = Math.max(0.02, Math.min(1.5, p.mm * f));
            p.pan = [p.pan[0] + (x - w / 2) * (p.mm - mm), p.pan[1] + (y - h / 2) * (p.mm - mm)];
            p.mm = mm;
          } else X = add(X, scale(p.n, -Math.sign(e.deltaY) * Math.max(0.3, base.minSpacing)));
          draw();
        },
        { passive: false },
      );
      p.el.addEventListener('dblclick', () => ((p.mm = 0), (p.pan = [0, 0]), draw()));
    }
    const observer = new ResizeObserver(() => draw());
    for (const p of panes) observer.observe(p.el);

    // (for the tests)
    Object.assign(root, { fu: { get T() { return T; }, get X() { return X; }, get bite() { return bite; }, get grey() { return grey; } } });
    refresh();
    if (current) {
      say('This is the position it has now. Choose a jaw to align it again automatically, or move it by hand.');
      void make().then(() => (busy(null), refresh()));
    } else if (jaw) void align(jaw, null);
    else {
      say('Move the new CBCT near its place. “Fine-tune” then brings it exactly onto a jaw.');
      void make().then(() => (busy(null), refresh()));
    }
  });
}
