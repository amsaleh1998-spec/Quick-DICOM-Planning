// Timeline panel: the CBCTs of one patient (T0, T1 …) – add, show, rename, order, align again, remove.
// The reading and the alignment window load with the first use (followUpUi.ts).

import { formatDicomDate } from '../dicomMeta';
import { filesFromDataTransfer } from '../dicom';
import { length, sub } from '../math';
import { type Measurement, measurementTimes } from '../app';
import type { TimePoint } from '../timeline';
import { mountTimelineBar, whenText } from '../timelineBar';
import { closePopovers } from './popover';
import { retryable, withFeature } from './lazy';
import { $, app, escapeHtml, setList, setStatus } from './shell';

const followUps = retryable(() => import('./followUpUi'));
const NAME = 'the follow-up CBCT window';

const exporter = retryable(() => import('./exportTimeline'));
/** The aligned CBCTs as DICOM series (asks which and how). */
export const exportTimeline = () => withFeature('the DICOM export', exporter, (m) => m.openExportTimeline());

export function addFollowUp() {
  closePopovers();
  if (!app.vol) return setStatus('Open the first CBCT, then add the later (or earlier) ones to it.', true);
  withFeature(NAME, followUps, (m) => m.openAddFollowUp());
}
/** Files dropped on the panel. */
function addFiles(files: Promise<File[]>) {
  withFeature(NAME, followUps, async (m) => m.addFollowUpFiles(await files));
}
for (const input of [$<HTMLInputElement>('tl-files'), $<HTMLInputElement>('tl-folder')])
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length) addFiles(Promise.resolve(files));
  };

const list = $('tl-list');
const edit = $('tl-edit');
const nameInput = $<HTMLInputElement>('tl-name');
const refreshBar = mountTimelineBar(app, $('viewport'), addFollowUp);

$('btn-tl-add').onclick = addFollowUp;
$('btn-tl-overlay').onclick = () => app.setOverlay(!app.times.overlay);
$('btn-tl-export').onclick = exportTimeline;
$('btn-open-followup').onclick = addFollowUp;
$('btn-tl-demo').onclick = () => withFeature(NAME, followUps, (m) => m.addDemoFollowUps());

const shownId = () => app.times.shown()?.id ?? 0;
nameInput.onchange = () => app.times.rename(shownId(), nameInput.value);
nameInput.onkeydown = (e) => {
  if (e.key === 'Enter') nameInput.blur();
};
$('btn-tl-earlier').onclick = () => app.times.move(shownId(), -1);
$('btn-tl-later').onclick = () => app.times.move(shownId(), 1);
$('btn-tl-align').onclick = () => {
  const id = shownId();
  if (id) withFeature(NAME, followUps, (m) => m.alignAgain(id));
};
$('btn-tl-remove').onclick = () => {
  const p = app.times.shownPoint();
  if (!p?.followUp) return;
  app.cancelPendingMeasurement();
  app.measurements = app.measurements.filter((m) => !measurementTimes(m).includes(p.id));
  app.times.remove(p.id);
  setStatus(`${p.label} removed from the timeline (Ctrl+Z brings it back).`);
};

app.onTimeShown = () => {
  const pts = app.times.points();
  const p = app.times.shownPoint();
  if (!p) return;
  const w = whenText(pts, p);
  if (app.pendingMeasurement) return setStatus(`${p.label} – click the ruler's second point here (Esc cancels it).`);
  const u = app.times.under();
  if (u) return setStatus(`${p.label} over ${u.label}: the slider above the views sets how transparent ${p.label} is.`);
  setStatus(`${[p.label, w.date, w.since].filter(Boolean).join(' · ')}${p.followUp ? '' : ' – the CBCT the plan is made on'}`);
};

// a CBCT dropped on the panel joins the timeline (elsewhere it opens on its own)
const panel = $('panel-timeline');
panel.addEventListener('dragover', (e) => {
  e.preventDefault();
  panel.classList.add('drop-here');
});
panel.addEventListener('dragleave', (e) => {
  if (!panel.contains(e.relatedTarget as Node | null)) panel.classList.remove('drop-here');
});
panel.addEventListener('drop', (e) => {
  panel.classList.remove('drop-here');
  if (!app.vol || !e.dataTransfer) return;
  e.preventDefault();
  e.stopPropagation();
  window.dispatchEvent(new Event('qdp-drop-taken')); // (the page's drop overlay goes)
  const dt = e.dataTransfer;
  addFiles(readDrop(dt));
});
async function readDrop(dt: DataTransfer): Promise<File[]> {
  // (the items are gone after the first await: the module is part of the page already)
  return filesFromDataTransfer(dt);
}

const ALIGNED = { upper: 'aligned on the maxilla', lower: 'aligned on the mandible', hand: 'placed by hand' };

/** Lengths of the rulers measured on a CBCT, to compare over time. */
function rulers(p: TimePoint): string {
  const all = app.measurements.filter((m) => m.kind === 'plane' && m !== app.pendingMeasurement?.m);
  const line = (name: string, ms: Measurement[]) => {
    if (!ms.length) return '';
    const more = ms.length > 6 ? ` … (${ms.length})` : '';
    return `<span class="tl-rulers">${name || (ms.length === 1 ? 'Ruler' : 'Rulers')}: ${ms.slice(0, 6).map((m) => length(sub(m.a, m.b)).toFixed(1)).join(' · ')} mm${more}</span>`;
  };
  // its own, then those from here to another CBCT (listed once, with the earlier of the two)
  const pts = app.times.points();
  const own = all.filter((m) => measurementTimes(m).length === 1 && measurementTimes(m)[0] === p.id);
  const to = pts.slice(pts.findIndex((q) => q.id === p.id) + 1).map((q) => line(escapeHtml(`${p.label} – ${q.label}`), all.filter((m) => measurementTimes(m).includes(p.id) && measurementTimes(m).includes(q.id))));
  return line('', own) + to.join('');
}

export function refreshTimeline() {
  refreshBar();
  const pts = app.times.points();
  const id = shownId();
  $('tl-empty').classList.toggle('hidden', app.times.active);
  $('tl-keys').classList.toggle('hidden', !app.times.active);
  const ov = $('btn-tl-overlay');
  ov.classList.toggle('hidden', !app.times.active);
  ov.setAttribute('aria-pressed', String(app.times.overlay));
  ov.textContent = app.times.overlay ? 'Transparency off' : 'Transparency: two CBCTs at once';
  $('btn-tl-export').classList.toggle('hidden', !app.times.active);
  $('tl-demo').classList.toggle('hidden', app.vol?.info.source !== 'Demo phantom' || app.times.active);
  setList(
    list,
    pts.map((p) => {
      const w = whenText(pts, p);
      const f = p.followUp;
      const how = f ? (f.sure ? ALIGNED[f.on] : `${ALIGNED[f.on]} <span class="tl-warn">– check it</span>`) : 'the plan is made on it';
      return {
        key: String(p.id),
        sel: p.id === id,
        html: `<span class="tl-item"><span class="name">${escapeHtml(p.label)}</span><span class="dim">${[w.date || (p.vol.info.seriesDescription ?? ''), w.since].filter(Boolean).map(escapeHtml).join(' · ')}</span><span class="dim">${how}</span>${rulers(p)}</span>`,
        onClick: () => app.showTime(p.id),
      };
    }),
  );
  const p = app.times.shownPoint();
  edit.classList.toggle('hidden', !p || !app.times.active);
  if (!p) return;
  if (document.activeElement !== nameInput) nameInput.value = p.label;
  const i = pts.findIndex((q) => q.id === id);
  $('btn-tl-earlier').toggleAttribute('disabled', i <= 0);
  $('btn-tl-later').toggleAttribute('disabled', i >= pts.length - 1);
  $('btn-tl-align').classList.toggle('hidden', !p.followUp);
  $('btn-tl-remove').classList.toggle('hidden', !p.followUp);
  const v = p.vol;
  $('tl-info').textContent = `${v.nx} × ${v.ny} × ${v.nz} voxels · ${v.spacing[0].toFixed(2)} mm${v.info.studyDate ? ` · ${formatDicomDate(v.info.studyDate)}` : ''}`;
}
