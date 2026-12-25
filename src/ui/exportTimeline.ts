// "Export DICOM" with several CBCTs: which of them, on one grid or in their original voxels – all in the
// open CBCT's coordinates, one folder each in a ZIP.

import { type Placed, alignedDescription, asPatientOf, commonBox, commonFrame, inPlace, onGrid, otherPatientData } from '../alignedDicom';
import { formatPatientName } from '../dicomMeta';
import { type DicomSource, dicomFiles, newUid } from '../dicomWrite';
import { projectFileName } from '../project';
import type { TimePoint } from '../timeline';
import { whenText } from '../timelineBar';
import { type ZipEntry, writeZip } from '../zip';
import { dialog, dialogHead } from './modal';
import { deliverFile } from './save';
import { app, escapeHtml as esc, hideLoading, setStatus, showLoading } from './shell';

type How = 'grid' | 'own';
type Area = 'all' | 'open';
interface Choice {
  ids: number[];
  how: How;
  area: Area;
  /** file them all under the open CBCT's patient */
  onePatient: boolean;
}

const ALIGNED = { upper: 'aligned on the maxilla', lower: 'aligned on the mandible', hand: 'placed by hand' };
const placed = (p: TimePoint): Placed => ({ vol: p.vol, T: p.followUp?.T ?? null });
const megabytes = (voxels: number) => {
  const mb = (voxels * 2) / 1e6;
  return mb < 1000 ? `${Math.max(1, Math.round(mb))} MB` : `${(mb / 1000).toFixed(1)} GB`;
};

/** Ask what to export, then write it. `only`: the CBCTs checked to begin with (default: all). */
export function openExportTimeline(only?: number[]) {
  const base = app.vol;
  if (!base) return setStatus('Open a CBCT first.', true);
  const pts = app.times.points();
  // (the box is that of the whole timeline, whatever is chosen: exported one by one they still match)
  const box = { all: commonBox(base, pts.map(placed), 'all'), open: commonBox(base, [], 'open') };
  const count = (a: Area) => box[a].dims.reduce((x, y) => x * y, 1);
  // a small, fine scan beside a large one: everything on its voxels would be huge
  const huge = count('all') > 500e6 && count('all') > 3 * count('open');
  const others = pts.some((p) => p.followUp && otherPatientData(base.info, p.vol.info));
  const row = (p: TimePoint) => {
    const w = whenText(pts, p), f = p.followUp;
    const how = f ? `${ALIGNED[f.on]}${f.sure ? '' : ' – check it'}` : 'the plan is made on it';
    return `<li><label class="check"><input type="checkbox" data-id="${p.id}" ${!only || only.includes(p.id) ? 'checked' : ''} /><span><b>${esc(p.label)}</b> <span class="muted">${esc([w.date, w.since, how].filter(Boolean).join(' · '))}</span></span></label></li>`;
  };
  const who = [formatPatientName(base.info.patientName), base.info.patientId && `ID ${base.info.patientId}`].filter(Boolean).join(', ');
  const { root, close } = dialog(
    'follow-up export-timeline',
    `${dialogHead('Export the aligned CBCTs as DICOM')}
    <p class="intro">Every CBCT in the coordinates of the open one, as aligned here – a folder of DICOM files each, in one ZIP.</p>
    <ul class="fu-studies">${pts.map(row).join('')}</ul>
    <div class="et-how">
      <label class="check"><input type="radio" name="et-how" value="grid" checked /><span><b>Same slices for all</b><span class="muted">Every CBCT on the open one's axes and voxel size: slice 100 shows the same place in each. Matches in any software.</span></span></label>
      <label class="et-area">Area <select id="et-area"><option value="all" ${huge ? '' : 'selected'}>Everything the CBCTs show</option><option value="open" ${huge ? 'selected' : ''}>Only what the open CBCT shows</option></select></label>
      <label class="check"><input type="radio" name="et-how" value="own" /><span><b>Original voxels</b><span class="muted">Nothing is resampled; only the position and direction in the files are new. For software that reads slices at an angle (3D Slicer, for example).</span></span></label>
    </div>
    ${others ? `<label class="check et-who"><input type="checkbox" id="et-who" /><span>File all under the open CBCT's patient${who ? ` (${esc(who)})` : ''}<span class="muted">Their names, IDs or dates of birth differ: other software would list them as different patients.</span></span></label>` : ''}
    <footer><span id="et-size" class="muted small"></span><span class="grow"></span><button class="fu-cancel">Cancel</button><button class="primary" id="et-go">Export</button></footer>`,
    () => {},
  );
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const choice = (): Choice => ({
    ids: [...root.querySelectorAll<HTMLInputElement>('[data-id]:checked')].map((b) => Number(b.dataset.id)),
    how: q<HTMLInputElement>('[name="et-how"]:checked').value as How,
    area: q<HTMLSelectElement>('#et-area').value as Area,
    onePatient: root.querySelector<HTMLInputElement>('#et-who')?.checked ?? false,
  });
  const refresh = () => {
    const c = choice();
    q('.et-area').classList.toggle('off', c.how !== 'grid');
    q<HTMLSelectElement>('#et-area').disabled = c.how !== 'grid';
    const n = c.ids.length;
    const voxels = c.how === 'grid' ? n * count(c.area) : pts.filter((p) => c.ids.includes(p.id)).reduce((s, p) => s + p.vol.data.length, 0);
    q('#et-size').textContent = !n ? 'Choose at least one CBCT.' : `${n} CBCT${n === 1 ? '' : 's'}${c.how === 'grid' ? `, ${box[c.area].dims.join(' × ')} voxels each` : ''} · ${megabytes(voxels)} unpacked`;
    q<HTMLButtonElement>('#et-go').disabled = !n;
  };
  root.addEventListener('change', refresh);
  refresh();
  q('.fu-cancel').onclick = close;
  q('#et-go').onclick = () => {
    const c = choice();
    close();
    void write(c);
  };
  q('#et-go').focus();
}

async function write(c: Choice) {
  const base = app.vol!;
  const all = app.times.points();
  const pts = all.filter((p) => c.ids.includes(p.id));
  const box = commonBox(base, all.map(placed), c.area);
  const frameUid = commonFrame(base);
  const name = projectFileName(app).replace(/\.qdp$/, '_aligned_DICOM');
  const used = new Set<string>();
  const jobs = pts.map((p) => {
    const own = p.vol.info;
    const src: DicomSource = c.how === 'grid' ? onGrid(base, placed(p), box) : inPlace(base, placed(p));
    const moved = c.onePatient && !!p.followUp && otherPatientData(base.info, own);
    if (moved) src.info = asPatientOf(base.info, src.info);
    let folder = [p.label, own.studyDate].filter(Boolean).join('_').replace(/[^\p{L}\p{N}\-. ]+/gu, '_').trim().replace(/\s+/g, '_') || 'CBCT';
    while (used.has(folder.toLowerCase())) folder += '_2';
    used.add(folder.toLowerCase());
    // (a study belongs to one patient: under another one it is a new study)
    return { src, folder, label: p.label, opts: { description: alignedDescription(p.label, !p.followUp, own), frameUid, ...(moved ? { studyUid: newUid() } : {}) } };
  });
  const total = jobs.reduce((s, j) => s + j.src.nz, 0);
  let text = '';
  async function* files(): AsyncGenerator<ZipEntry> {
    for (const [i, j] of jobs.entries()) {
      text = `Writing ${j.label}${jobs.length > 1 ? ` (${i + 1} of ${jobs.length})` : ''}…`;
      for await (const f of dicomFiles(j.src, j.opts)) yield { name: `${name}/${j.folder}/${f.name}`, data: f.data };
    }
  }
  try {
    showLoading('Writing the DICOM files…', 0);
    const blob = await writeZip(files(), (f) => showLoading(text, f), undefined, total);
    hideLoading();
    const ok = await deliverFile(blob, `${name}.zip`, { description: 'DICOM series (ZIP)', accept: { 'application/zip': ['.zip'] } });
    setStatus(ok ? `Exported ${pts.map((p) => p.label).join(', ')} as DICOM in the coordinates of the open CBCT: ${name}.zip (${(blob.size / 1e6).toFixed(1)} MB, a folder each)` : 'Export cancelled');
  } catch (e) {
    console.error(e);
    setStatus(`DICOM export failed: ${(e as Error).message}`, true);
  } finally {
    hideLoading();
  }
}
