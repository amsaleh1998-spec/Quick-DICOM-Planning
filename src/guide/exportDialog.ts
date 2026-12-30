// Exporting the surgical guide, and calibration pieces for its sleeves.
//
// The guide: every kind of seat in it (implant sleeves, pin sleeves, custom tubes' bores) gets an
// offset ON THE DIAMETER (exported seat Ø = nominal + offset); it changes only the exported mesh –
// the plan keeps the nominal sleeve. The last offset of each kind and named sets of offsets are kept
// in this browser. The guide is built again with them in the worker, made watertight, and delivered
// in a ZIP with a note of the offsets (also in the STL's name and the plan, for the report).
//
// The calibration piece: one seat per offset (same tube height, wall and stop as the guide's),
// labelled, with instructions – from the export dialog, the library, or a tube's panel.

import type { App } from '../app';
import type { ExportHooks } from '../exportStl';
import { invert } from '../affine';
import { formatPatientName } from '../dicomMeta';
import { allLibrarySleeves } from '../implantLibrary';
import { SLEEVE_TUBE_WALL } from '../implant';
import { stlBytes } from '../stl';
import { writeZip } from '../zip';
import type { Vec3 } from '../math';
import type { GuideSpec } from './engine/field';
import type { Terrain } from './engine/terrain';
import { EdgeCheck, MAX_OFFSET, SeatOffsets, offsetText, soupOf } from './engine/export';
import { CalibrationSeat, SUGGESTED_RANGE, calibrationInstructions, offsetRange } from './engine/calibration';
import { deleteOffsetSet, lastOffsets, offsetSets, rememberOffsets, saveOffsetSet } from './offsetStore';
import { runGuideJob } from './guideClient';
import type { GuideExportRecord } from './guidePlan';

export const DEMO_NOTICE =
  'For demonstration and educational purposes only - not a medical device, not for clinical use, diagnosis or treatment planning, and not for making guides for patients.';
/** In the STL's header (80 ASCII characters with the coordinate system and what it is). */
const HEADER_NOTICE = 'DEMO AND EDUCATION ONLY, NOT FOR CLINICAL USE';

/** A kind of seat in the guide: its offset applies to every tube with it. */
export interface SeatKind {
  key: string;
  name: string;
  kind: 'implant' | 'pin' | 'bore';
  /** nominal seat Ø (a sleeve's outer Ø, or a custom tube's bore), mm */
  nominal: number;
  /** a tube with it: outer Ø and height (the calibration piece copies them) */
  outer: number;
  height: number;
  /** the implants / pins with it */
  users: string[];
}

/** What the designer hands the dialog: the guide's seats and inputs as last built. */
export interface ExportSource {
  seats(): SeatKind[];
  current(): { spec: GuideSpec; path: Vec3; Hp: Terrain; components: number } | null;
  busy(): boolean;
  record(r: GuideExportRecord): void;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const safe = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[^\w.+-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'x';
const kindLabel = { implant: 'implant sleeve', pin: 'pin sleeve', bore: 'custom tube, no sleeve' };
const ZIP_TYPE = { description: 'ZIP (STL and notes)', accept: { 'application/zip': ['.zip'] } };
const fmt = (x: number) => x.toFixed(2);

/** The dialog open now (one at a time): closing it also drops its key handler. */
let closeOpen: (() => void) | null = null;

/** A dialog shell like the app's others: Esc / × / a click outside closes it. */
function openModal(cls: string, title: string, body: string): { m: HTMLDivElement; close: () => void } {
  closeOpen?.();
  const m = document.createElement('div');
  m.className = 'modal-backdrop';
  m.innerHTML = `
    <div class="modal export-stl ${cls}" role="dialog" aria-modal="true" aria-labelledby="${cls}-title">
      <header><h2 id="${cls}-title">${title}</h2><button class="modal-close" title="Close (Esc)">×</button></header>
      ${body}
    </div>`;
  document.body.append(m);
  const close = () => {
    m.remove();
    if (closeOpen === close) closeOpen = null;
    window.removeEventListener('keydown', onKey, true);
  };
  closeOpen = close;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopImmediatePropagation();
      close();
    }
  };
  window.addEventListener('keydown', onKey, true);
  m.addEventListener('pointerdown', (e) => e.target === m && close());
  m.querySelector<HTMLButtonElement>('.modal-close')!.onclick = close;
  return { m, close };
}

const watertightText = (c: EdgeCheck) =>
  c.open || c.nonManifold || c.misoriented ? `not watertight (${c.open} open, ${c.nonManifold} non-manifold, ${c.misoriented} flipped edges)` : 'watertight';

/** The base of file names: the patient's name, as in the other exports (files stay on this computer). */
function baseName(app: App): string {
  const who = app.vol ? formatPatientName(app.vol.info.patientName) : '';
  return who ? safe(who.replace(',', '')) : 'plan';
}

// ---- the guide ----------------------------------------------------------------------------------

export function showGuideExport(app: App, hooks: ExportHooks, src: ExportSource) {
  const cur = src.current();
  if (!cur) {
    hooks.setStatus(src.busy() ? 'The guide is still being built – export it when it is done.' : 'Design a guide first (Testing → Surgical guide): there is nothing to export yet.', true);
    return;
  }
  const seats = src.seats();
  const last = lastOffsets();
  const sets = offsetSets();
  const rows = seats
    .map(
      (s) => `<tr data-key="${esc(s.key)}">
        <td><b>${esc(s.name)}</b><div class="muted small">${kindLabel[s.kind]} · ${esc(s.users.join(', '))}</div></td>
        <td class="num">${fmt(s.nominal)}</td>
        <td class="num"><input type="number" class="gx-off" step="0.01" min="${-MAX_OFFSET}" max="${MAX_OFFSET}" value="${fmt(last[s.key] ?? 0)}" aria-label="Offset on the diameter for ${esc(s.name)}, mm" /></td>
        <td class="num gx-res"></td>
        <td><button class="link-btn gx-cal" title="A test print with this seat at several offsets, to find the right one for your printer">Calibration piece…</button></td>
      </tr>`,
    )
    .join('');
  const coords = `<option value="dicom">${app.vol?.info.patientAffine ? 'CBCT – DICOM patient coordinates' : 'CBCT coordinates'}</option>${app.scans
    .filter((sc) => sc.transform)
    .map((sc) => `<option value="scan${sc.id}">Intraoral scan: ${esc(sc.name)} (coordinates of its file)</option>`)
    .join('')}`;
  const { m, close } = openModal(
    'guide-export',
    'Export surgical guide',
    `<p class="warn small gx-notice">${esc(DEMO_NOTICE)} The notice goes with the files.</p>
      <p class="muted">The guide as designed, as one watertight STL ready to print, in a ZIP with a note of the offsets used.</p>
      <h4>Sleeve fit</h4>
      <p class="muted small">The offset is on the seat's <b>diameter</b>, in mm: each seat is exported at its nominal Ø <b>+ the offset</b> (more: looser, less: tighter). It changes only the exported guide – the plan keeps the nominal sleeve. Find the right offset for your printer and resin with a calibration piece.</p>
      ${
        seats.length
          ? `<table class="gx-table"><thead><tr><th>Seat</th><th class="num">Nominal Ø</th><th class="num">Offset on Ø</th><th class="num">Exported Ø</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
          : '<p class="muted small">No tubes in the guide.</p>'
      }
      <div class="gx-sets">
        <label>Offset set <select id="gx-set"><option value="">–</option>${Object.keys(sets)
          .sort()
          .map((n) => `<option value="${esc(n)}">${esc(n)}</option>`)
          .join('')}</select></label>
        <button id="gx-set-del" class="link-btn" title="Delete this set from the browser">Delete</button>
        <input id="gx-set-name" type="text" placeholder="Printer + resin" maxlength="60" aria-label="Name of a new offset set" />
        <button id="gx-set-save" title="Keep these offsets under this name, in this browser">Save as set</button>
      </div>
      <p class="muted small">Offsets are kept in this browser (the last one for each sleeve, and named sets – one per printer and resin, say); nothing is uploaded.</p>
      <h4>Coordinates</h4>
      <label class="check">Export in <select id="gx-coords">${coords}</select></label>
      <footer><span class="muted small" id="gx-info"></span><button class="primary" id="gx-go">Export guide</button></footer>`,
  );
  const inputs = () => [...m.querySelectorAll<HTMLTableRowElement>('tr[data-key]')].map((tr) => ({ tr, key: tr.dataset.key!, input: tr.querySelector<HTMLInputElement>('.gx-off')! }));
  const read = (): { offsets: SeatOffsets; bad: string | null } => {
    const offsets: SeatOffsets = {};
    let bad: string | null = null;
    for (const { key, input } of inputs()) {
      const v = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(v) || Math.abs(v) > MAX_OFFSET + 1e-9) bad = `An offset must be between −${MAX_OFFSET} and +${MAX_OFFSET} mm.`;
      else offsets[key] = Math.round(v * 1000) / 1000;
    }
    return { offsets, bad };
  };
  const update = () => {
    const { offsets, bad } = read();
    for (const { tr, key, input } of inputs()) {
      const s = seats.find((x) => x.key === key)!;
      const o = offsets[key];
      input.classList.toggle('invalid', o === undefined);
      tr.querySelector('.gx-res')!.textContent = o === undefined ? '–' : fmt(s.nominal + o);
    }
    const info = m.querySelector('#gx-info')!;
    info.textContent = bad ?? (cur.components === 1 ? 'One piece' : `${cur.components} separate pieces`);
    info.classList.toggle('error-text', !!bad);
    m.querySelector<HTMLButtonElement>('#gx-go')!.disabled = !!bad;
  };
  m.addEventListener('input', update);
  update();
  // sets
  const setSel = m.querySelector<HTMLSelectElement>('#gx-set')!;
  setSel.onchange = () => {
    const s = offsetSets()[setSel.value];
    if (!s) return;
    for (const { key, input } of inputs()) if (s[key] !== undefined) input.value = fmt(s[key]);
    m.querySelector<HTMLInputElement>('#gx-set-name')!.value = setSel.value;
    update();
  };
  m.querySelector<HTMLButtonElement>('#gx-set-save')!.onclick = () => {
    const name = m.querySelector<HTMLInputElement>('#gx-set-name')!.value.trim();
    const { offsets, bad } = read();
    if (!name || bad) return;
    saveOffsetSet(name, offsets);
    if (![...setSel.options].some((o) => o.value === name)) setSel.add(new Option(name, name));
    setSel.value = name;
  };
  m.querySelector<HTMLButtonElement>('#gx-set-del')!.onclick = () => {
    if (!setSel.value) return;
    deleteOffsetSet(setSel.value);
    setSel.remove(setSel.selectedIndex);
    setSel.value = '';
  };
  // a calibration piece for a row's seat
  for (const { tr, key } of inputs())
    tr.querySelector<HTMLButtonElement>('.gx-cal')!.onclick = () => {
      const s = seats.find((x) => x.key === key)!;
      showCalibration(app, hooks, { seat: { name: s.name, seat: s.nominal, outer: s.outer, height: s.height }, seats });
    };

  m.querySelector<HTMLButtonElement>('#gx-go')!.onclick = async () => {
    const { offsets, bad } = read();
    if (bad) return;
    const sel = m.querySelector<HTMLSelectElement>('#gx-coords')!;
    const inScan = app.scans.find((sc) => `scan${sc.id}` === sel.value && sc.transform) ?? null;
    const coordsLabel = sel.selectedOptions[0]?.textContent ?? '';
    close();
    rememberOffsets(offsets);
    // world -> the file's coordinates: DICOM patient (LPS), or the chosen scan's file
    const affine = inScan ? invert(inScan.transform!) : (app.vol?.info.patientAffine ?? null);
    const space = !inScan && app.vol?.info.patientAffine ? 'LPS' : null;
    try {
      hooks.showLoading('Building the guide for printing…', 0);
      const r = await runGuideJob<{ pos: Float32Array; idx: Uint32Array; check: EdgeCheck; components: number }>(
        { type: 'export', spec: cur.spec, path: cur.path, Hp: cur.Hp, offsets, affine: affine ? Array.from(affine) : null },
        (f, st) => hooks.showLoading(`Building the guide for printing: ${st.toLowerCase()}…`, f),
      );
      const tight = watertightText(r.check);
      const seatsUsed = seats.map((s) => ({ name: s.name, kind: s.kind, nominal: s.nominal, offset: offsets[s.key] ?? 0 }));
      const tag = seatsUsed.map((s) => `${safe(s.name)}${offsetText(s.offset)}`).join('_');
      const base = baseName(app);
      const stlName = `${base}_surgical-guide${tag ? `_${tag}` : ''}.stl`.slice(0, 200);
      const date = new Date();
      const note = [
        'Surgical guide - Quick DICOM Planning',
        '',
        DEMO_NOTICE,
        '',
        `File: ${stlName}`,
        `Exported: ${date.toISOString()}`,
        `Coordinates: ${coordsLabel}${space ? ' (LPS, mm)' : ' (mm)'}`,
        `Mesh: ${(r.idx.length / 3).toLocaleString('en')} triangles, ${tight}, ${r.components === 1 ? 'one piece' : `${r.components} pieces`}.`,
        '',
        'Seat offsets (on the DIAMETER, mm; exported seat = nominal + offset; the plan keeps the nominal sleeve):',
        ...seatsUsed.map((s) => `  ${s.name} (${kindLabel[s.kind]}): nominal Ø${fmt(s.nominal)}, offset ${offsetText(s.offset)}, exported Ø${fmt(s.nominal + s.offset)}`),
        ...(seatsUsed.length ? [] : ['  (no tubes)']),
      ].join('\n');
      hooks.showLoading('Writing the STL…', 0.97);
      const stl = stlBytes(soupOf(r.pos, r.idx), HEADER_NOTICE, space, 'surgical guide');
      const blob = await writeZip([
        { name: stlName, data: stl },
        { name: 'surgical-guide-note.txt', data: new TextEncoder().encode(note) },
      ]);
      hooks.hideLoading();
      const zipName = `${base}_surgical-guide.zip`;
      const ok = await hooks.deliver(blob, zipName, ZIP_TYPE);
      if (ok) src.record({ date: date.toISOString(), file: stlName, coords: coordsLabel, seats: seatsUsed, triangles: r.idx.length / 3, watertight: tight === 'watertight' });
      hooks.setStatus(
        ok
          ? `Exported the guide as ${zipName} (${(r.idx.length / 3).toLocaleString()} triangles, ${tight}${seatsUsed.length ? `; offsets ${seatsUsed.map((s) => `${s.name} ${offsetText(s.offset)}`).join(', ')}` : ''})`
          : 'Export cancelled',
        tight !== 'watertight',
      );
    } catch (e) {
      hooks.hideLoading();
      if ((e as Error).message !== 'replaced') hooks.setStatus(`The guide could not be exported: ${(e as Error).message}`, true);
    }
  };
}

// ---- the calibration piece --------------------------------------------------------------------

interface CalChoice {
  value: string;
  label: string;
  seat: CalibrationSeat;
}

/**
 * The calibration dialog: a seat (the guide's, a library sleeve's or a custom bore), the offsets
 * (from, to, step), and the piece, with instructions, as a ZIP.
 */
export function showCalibration(app: App, hooks: ExportHooks, preset?: { seat?: CalibrationSeat; seats?: SeatKind[] }) {
  const choices: CalChoice[] = [];
  const guideSeats = preset?.seats ?? [];
  for (const s of guideSeats) choices.push({ value: `g:${s.key}`, label: `In the guide: ${s.name} (${kindLabel[s.kind]})`, seat: { name: s.name, seat: s.nominal, outer: s.outer, height: s.height } });
  for (const v of allLibrarySleeves()) {
    const seat = { name: v.label.split(': ').pop()!, seat: v.outer, outer: +(v.outer + 2 * SLEEVE_TUBE_WALL).toFixed(2), height: v.height };
    choices.push({ value: `l:${v.id}`, label: `Library ${v.kind === 'pin' ? 'pin sleeve' : 'sleeve'}: ${v.label}`, seat });
  }
  if (preset?.seat && !choices.some((c) => c.seat.name === preset.seat!.name && c.seat.seat === preset.seat!.seat)) choices.unshift({ value: 'p:', label: preset.seat.name, seat: preset.seat });
  const pick = preset?.seat ? (choices.find((c) => c.seat.name === preset.seat!.name && c.seat.seat === preset.seat!.seat)?.value ?? 'custom') : (choices[0]?.value ?? 'custom');
  const { m, close } = openModal(
    'guide-cal',
    'Calibration piece',
    `<p class="warn small">${esc(DEMO_NOTICE)}</p>
      <p class="muted">A test print to find how tightly a sleeve fits its printed seat: a plate of seats exactly like the guide's (the same tube height, wall and stop), each wider or narrower by an offset on its <b>diameter</b>, with the offset raised beside it.</p>
      <h4>Seat</h4>
      <label class="check">For <select id="gc-seat">${choices.map((c) => `<option value="${esc(c.value)}">${esc(c.label)}</option>`).join('')}<option value="custom">Custom tube (a bore, no sleeve)…</option></select></label>
      <div id="gc-custom" class="gc-row">
        <label>Seat / bore Ø <input type="number" id="gc-d" step="0.05" min="0.5" max="12" value="2.2" /></label>
        <label>Tube outer Ø <input type="number" id="gc-o" step="0.1" min="1" max="16" value="5" /></label>
        <label>Height <input type="number" id="gc-h" step="0.5" min="2" max="15" value="5" /></label>
      </div>
      <p class="muted small" id="gc-seat-info"></p>
      <h4>Offsets on the diameter (mm)</h4>
      <div class="gc-row">
        <label>From <input type="number" id="gc-from" step="0.01" value="${SUGGESTED_RANGE.from.toFixed(2)}" /></label>
        <label>To <input type="number" id="gc-to" step="0.01" value="${SUGGESTED_RANGE.to.toFixed(2)}" /></label>
        <label>Step <input type="number" id="gc-step" step="0.01" min="0.01" value="${SUGGESTED_RANGE.step.toFixed(2)}" /></label>
      </div>
      <p class="muted small" id="gc-offsets"></p>
      <h4>Printing it</h4>
      <p class="small"><b>Print it exactly as you print guides</b> – the same printer, resin, layer height, orientation (the side marked TOP as a guide's top), supports, washing and curing. Push the sleeve into each seat down to the tube's top; the smallest offset whose seat takes it fully, straight and firmly, without force and without play, is the one to enter for this sleeve when exporting the guide. These instructions come with the STL.</p>
      <footer><span class="muted small" id="gc-info"></span><button class="primary" id="gc-go">Export calibration piece</button></footer>`,
  );
  const sel = m.querySelector<HTMLSelectElement>('#gc-seat')!;
  sel.value = pick;
  const num = (id: string) => Number(m.querySelector<HTMLInputElement>(`#${id}`)!.value);
  const seatNow = (): CalibrationSeat | null => {
    if (sel.value !== 'custom') return choices.find((c) => c.value === sel.value)?.seat ?? null;
    const d = num('gc-d'), o = num('gc-o'), h = num('gc-h');
    if (!(d >= 0.5 && o >= d + 1 && h >= 2 && h <= 15)) return null;
    return { name: `Bore Ø${+d.toFixed(2)}`, seat: d, outer: o, height: h };
  };
  const offsetsNow = () => {
    const from = num('gc-from'), to = num('gc-to'), step = num('gc-step');
    if (![from, to, step].every(Number.isFinite) || step < 0.005 || Math.abs(from) > MAX_OFFSET || Math.abs(to) > MAX_OFFSET) return [];
    return offsetRange(from, to, step).slice(0, 16);
  };
  const update = () => {
    m.querySelector('#gc-custom')!.classList.toggle('hidden', sel.value !== 'custom');
    const s = seatNow(), offs = offsetsNow();
    m.querySelector('#gc-seat-info')!.textContent = s ? `Seat Ø${fmt(s.seat)} mm in a tube Ø${s.outer} mm, ${s.height} mm high.` : 'The tube must be at least 1 mm wider than its bore, 2–15 mm high.';
    m.querySelector('#gc-offsets')!.textContent = offs.length
      ? `${offs.length} seats: ${offs.map((o) => (s ? `${offsetText(o)} (Ø${fmt(s.seat + o)})` : offsetText(o))).join(', ')}.`
      : `Choose a range within ±${MAX_OFFSET} mm and a step of at least 0.01 mm (16 seats at most).`;
    const ok = !!s && offs.length > 0;
    m.querySelector('#gc-info')!.textContent = ok ? `${offs.length} seats` : '';
    m.querySelector<HTMLButtonElement>('#gc-go')!.disabled = !ok;
  };
  m.addEventListener('input', update);
  m.addEventListener('change', update);
  update();
  m.querySelector<HTMLButtonElement>('#gc-go')!.onclick = async () => {
    const seat = seatNow(), offsets = offsetsNow();
    if (!seat || !offsets.length) return;
    close();
    try {
      hooks.showLoading('Building the calibration piece…', 0);
      const r = await runGuideJob<{ pos: Float32Array; idx: Uint32Array; check: EdgeCheck; components: number; size: [number, number, number] }>(
        { type: 'calibration', seat, offsets },
        (f, st) => hooks.showLoading(`Building the calibration piece: ${st.toLowerCase()}…`, f),
      );
      const tight = watertightText(r.check);
      const range = `${offsetText(offsets[0])}_to_${offsetText(offsets[offsets.length - 1])}`;
      const stem = `calibration_${safe(seat.name)}_${range}`;
      const text =
        calibrationInstructions(seat, offsets, DEMO_NOTICE) +
        `\n\nFile: ${stem}.stl – ${r.size[0].toFixed(0)} × ${r.size[1].toFixed(0)} mm plate, ${(r.idx.length / 3).toLocaleString('en')} triangles, ${tight}.\n`;
      hooks.showLoading('Writing the STL…', 0.97);
      const blob = await writeZip([
        { name: `${stem}.stl`, data: stlBytes(soupOf(r.pos, r.idx), HEADER_NOTICE, null, `calibration piece ${seat.name}`) },
        { name: `${stem}_instructions.txt`, data: new TextEncoder().encode(text) },
      ]);
      hooks.hideLoading();
      const ok = await hooks.deliver(blob, `${stem}.zip`, ZIP_TYPE);
      hooks.setStatus(ok ? `Exported the calibration piece for ${seat.name} (${offsets.length} seats, ${tight}) as ${stem}.zip – print it as you print guides.` : 'Export cancelled', tight !== 'watertight');
    } catch (e) {
      hooks.hideLoading();
      if ((e as Error).message !== 'replaced') hooks.setStatus(`The calibration piece could not be made: ${(e as Error).message}`, true);
    }
  };
}
