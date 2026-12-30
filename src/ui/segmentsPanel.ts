// Segments panel: automatic segmentation, the segment list and editing, manual region growing
// and cuts.

import { showDentalSegmentator } from '../ai/dentalSegmentator';
import { isTeethModelClass, isToothClass, jawOfClass } from '../ai/aiClasses';
import { Segment, segmentInSlices } from '../segment';
import { bindLowerThreshold } from './viewSettings';
import { $, app, escapeHtml, fromHex, rgbCss, setList, setStatus, toHex } from './shell';

document.querySelectorAll<HTMLButtonElement>('[data-seg-preset]').forEach(
  (b) => (b.onclick = () => app.newSegment(Number(b.dataset.segPreset))),
);
const segName = $<HTMLInputElement>('seg-name');
const segColor = $<HTMLInputElement>('seg-color');
segName.oninput = () => {
  const s = app.activeSegment();
  if (s) {
    s.name = segName.value.slice(0, 40);
    app.changed();
  }
};
segName.onblur = () => {
  const s = app.activeSegment();
  if (s && !s.name.trim()) {
    s.name = `Segment ${s.id}`;
    app.changed();
  }
};
segName.onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') segName.blur();
};
segColor.oninput = () => {
  const s = app.activeSegment();
  if (!s) return;
  const h = segColor.value;
  s.color = fromHex(h);
  app.changed();
};
const segOpacity = $<HTMLInputElement>('seg-opacity');
segOpacity.oninput = () => {
  const s = app.activeSegment();
  if (!s) return;
  s.opacity = Number(segOpacity.value);
  app.changed();
};
$('btn-ai-seg').onclick = () => showDentalSegmentator(app, { setStatus });
$('btn-seg-nerves').onclick = () => {
  if (app.activeSegId === null) return;
  const made = app.nervesFromCanal(app.activeSegId);
  setStatus(
    made.length
      ? `Nerve path${made.length > 1 ? 's' : ''} created along the canal (${made.join(' and ')}) – check them on the cross-sections; implants closer than 2 mm are flagged.`
      : 'No new nerve path: both sides are already traced (delete a nerve first to replace it) or the canal is too small.',
    !made.length,
  );
};
$('btn-seg-grow').onclick = () => app.setSegTool(app.segTool === 'grow' ? null : 'grow');
$('btn-seg-regrow').onclick = () => app.activeSegId !== null && app.regrowSegment(app.activeSegId);
$('btn-seg-clear').onclick = () => app.activeSegId !== null && app.clearSegment(app.activeSegId);
$('btn-seg-delete').onclick = () => app.activeSegId !== null && app.deleteSegment(app.activeSegId);
bindLowerThreshold($<HTMLInputElement>('seg-thr'), $<HTMLInputElement>('seg-thr-num'));
const segShow2d = $<HTMLInputElement>('seg-show-2d');
// what the 3D view shows once there are segments: only them, them in the whole scan, or the
// whole scan as before segmenting (both switches agree)
for (const id of ['seg-3d-mode', 'vr-3d-mode'])
  $(id).querySelectorAll<HTMLButtonElement>('button').forEach(
    (b) =>
      (b.onclick = () => {
        app.seg3dMode = b.dataset.m as typeof app.seg3dMode;
        app.changed();
      }),
  );
segShow2d.onchange = () => {
  app.showSegOverlay = segShow2d.checked;
  app.changed();
};
$('btn-cut').onclick = () => (app.segTool === 'cut' ? app.setSegTool(null) : app.startCut());
const cutDepth = $<HTMLSelectElement>('cut-depth');
cutDepth.onchange = () => {
  app.cutDepth = cutDepth.value ? Number(cutDepth.value) : null;
  app.changed();
};

const segList = $('seg-list');
const cutList = $('cut-list');

/** the jaws whose teeth are listed one by one (each tooth a segment of its own) */
const openTeeth = new Set<'upper' | 'lower'>();
let lastActive: number | null = null;

/** The two switches of a row: shown in 3D, shown in the slices. */
const visButtons = (in3d: boolean, inSlices: boolean) =>
  `<button data-act="3d" class="seg-vis${in3d ? ' on' : ''}" aria-pressed="${in3d}" title="${in3d ? 'Shown' : 'Hidden'} in the 3D view – click to ${in3d ? 'hide' : 'show'}">3D</button>` +
  `<button data-act="slices" class="seg-vis${inSlices ? ' on' : ''}" aria-pressed="${inSlices}" title="${inSlices ? 'Shown' : 'Hidden'} in the slices – click to ${inSlices ? 'hide' : 'show'}">Slices</button>`;

export function refreshSegmentsPanel() {
  const seg = app.seg;
  const tool = app.segTool;
  const cm3 = (v: number) => (v * seg.voxelVolume) / 1000;
  const row = (g: Segment, sub = false) => ({
    key: String(g.id),
    sel: g.id === app.activeSegId,
    html:
      `<span class="swatch${sub ? ' sub' : ''}" style="background:${rgbCss(g.color)}"></span><span class="name">${escapeHtml(g.name)}</span>` +
      // (the teeth's names need the room: their volume is in the selected segment's box)
      `<span class="dim">${g.ai ? (isTeethModelClass(g.ai.cls) ? (sub ? '' : 'AI') : `AI · ${cm3(g.voxels).toFixed(2)} cm³`) : g.seeds.length ? `${cm3(g.voxels).toFixed(2)} cm³` : 'empty – click it'}</span>` +
      visButtons(g.visible, segmentInSlices(g)),
    onClick: () => app.selectSegment(g.id),
    onButton: (act: string) => (act === 'slices' ? app.setSegmentInSlices(g.id, !segmentInSlices(g)) : app.setSegmentVisible(g.id, !g.visible)),
  });
  // teeth that are segments of their own: one row per jaw, which opens to the single teeth
  const jaw = (g: Segment) => (g.ai && isToothClass(g.ai.cls) ? jawOfClass(g.ai.cls) : null);
  const active = app.activeSegment();
  if (app.activeSegId !== lastActive) {
    lastActive = app.activeSegId;
    const j = active && jaw(active);
    if (j) openTeeth.add(j);
  }
  const rows: ReturnType<typeof row>[] = [];
  const done = new Set<string>();
  for (const g of seg.segments) {
    const j = jaw(g);
    if (!j) {
      rows.push(row(g));
      continue;
    }
    if (done.has(j)) continue;
    done.add(j);
    const teeth = seg.segments.filter((t) => jaw(t) === j);
    const open = openTeeth.has(j);
    const in3d = teeth.some((t) => t.visible), inSlices = teeth.some(segmentInSlices);
    rows.push({
      key: `teeth-${j}`,
      sel: false,
      html:
        `<button data-act="open" class="seg-open" aria-expanded="${open}" title="${open ? 'Close' : 'Show each tooth'}">${open ? '▾' : '▸'}</button>` +
        `<span class="name">${j === 'upper' ? 'Upper' : 'Lower'} teeth</span><span class="dim">${teeth.length} · AI</span>` +
        visButtons(in3d, inSlices),
      onClick: () => toggle(),
      onButton: (act) => {
        if (act === 'open') return toggle();
        for (const t of teeth) {
          if (act === 'slices') app.setSegmentInSlices(t.id, !inSlices);
          else app.setSegmentVisible(t.id, !in3d);
        }
      },
    });
    const toggle = () => {
      if (open) openTeeth.delete(j);
      else openTeeth.add(j);
      refreshSegmentsPanel();
    };
    if (open) rows.push(...teeth.map((t) => row(t, true)));
  }
  setList(segList, rows);
  const s = app.activeSegment();
  $('seg-edit').classList.toggle('hidden', !s);
  if (s) {
    if (document.activeElement !== segName) segName.value = s.name;
    if (document.activeElement !== segColor) segColor.value = toHex(s.color);
    if (document.activeElement !== segOpacity) segOpacity.value = String(s.opacity ?? 1);
    $('seg-opacity-val').textContent = `${Math.round((s.opacity ?? 1) * 100)} %`;
    const grow = $('btn-seg-grow');
    grow.classList.toggle('active', tool === 'grow');
    grow.textContent = tool === 'grow' ? 'Clicking… (Esc)' : 'Click to add';
    const thr = s.seeds.length ? `${Math.round(Math.min(...s.seeds.map((d) => d.lo)))}–${Math.round(Math.max(...s.seeds.map((d) => d.hi)))}` : '–';
    const vol = `${((s.voxels * seg.voxelVolume) / 1000).toFixed(2)} cm³`;
    $('seg-info').textContent = s.ai
      ? `Automatic (${s.ai.model})${s.seeds.length ? ` + ${s.seeds.length} click${s.seeds.length === 1 ? '' : 's'}` : ''} · ${vol}`
      : `${s.seeds.length} click${s.seeds.length === 1 ? '' : 's'} · threshold ${thr} · ${vol}`;
    $('btn-seg-nerves').classList.toggle('hidden', s.ai?.cls !== 5);
    $('btn-seg-regrow').toggleAttribute('disabled', !s.seeds.length);
  }
  const hasSegs = app.seg.segments.some((g) => g.voxels > 0);
  document.querySelectorAll<HTMLElement>('[data-seg3d]').forEach((el) => el.classList.toggle('hidden', !hasSegs));
  for (const id of ['seg-3d-mode', 'vr-3d-mode'])
    $(id).querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      const on = b.dataset.m === app.seg3dMode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
  segShow2d.checked = app.showSegOverlay;
  const cutBtn = $('btn-cut');
  cutBtn.classList.toggle('active', tool === 'cut');
  cutBtn.textContent = tool === 'cut' ? 'Drawing… (Esc)' : 'Draw cut';
  cutDepth.value = app.cutDepth === null ? '' : String(app.cutDepth);
  setList(
    cutList,
    seg.cuts.map((c, i) => ({
      key: String(c.id),
      sel: false,
      html: `<span class="swatch" style="background:rgb(255,122,40)"></span><span class="name">Cut ${i + 1} · ${c.kind === 'pano' ? 'panoramic' : escapeHtml(c.viewName)}</span><span class="dim">${c.depth === null ? 'whole' : `±${c.depth} mm`}</span><button data-act="del" title="Delete this cut">✕</button>`,
      onClick: () => {},
      onButton: () => app.deleteCut(c.id),
    })),
  );
  document.querySelectorAll<HTMLButtonElement>('[data-seg-preset]').forEach((b) => b.toggleAttribute('disabled', !app.vol));
  $('btn-cut').toggleAttribute('disabled', !app.vol);
}
