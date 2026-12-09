// Implants panel → Guide tube: the cylinder of the surgical guide on the selected implant's axis –
// bore, outer diameter, height and its distance from the implant platform to its bottom end – and
// what it runs into (another tube, the scan it sits on, a neighbouring tooth).

import type { Implant } from '../implant';
import { collisionText } from '../guide/collisions';
import { findModel } from '../implantLibrary';
import { $, app, clampNum, escapeHtml } from './shell';
import { loadGuideDesigner } from './guideLoad';

const on = $<HTMLInputElement>('tube-on');
const fields = $('tube-fields');
const inner = $<HTMLInputElement>('tube-inner');
const outer = $<HTMLInputElement>('tube-outer');
const height = $<HTMLInputElement>('tube-height');
const offset = $<HTMLInputElement>('tube-offset');
const warn = $('tube-warn');
const badge = $('tube-badge');
const kind = $<HTMLSelectElement>('tube-kind');
const offsetSel = $<HTMLSelectElement>('tube-offset-sel');
const sleeveInfo = $('tube-sleeve-info');

kind.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp?.tube) return;
  app.setTubeSleeve(imp, kind.value.startsWith('sleeve:') ? kind.value.slice(7) : null);
  app.commitHistory();
};
offsetSel.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp?.tube) return;
  app.setTube(imp, { offset: Number(offsetSel.value) });
  app.commitHistory();
};

on.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp) return;
  if (!on.checked) app.setTube(imp, null);
  else if (imp.pin) {
    // a pin's tube: a bore for the pin (or its library sleeve), 3 mm above where it enters the bone
    const d = imp.diameter;
    app.setTube(imp, { inner: +(d + 0.1).toFixed(2), outer: +(d + 3).toFixed(2), height: 5, offset: 3, sleeve: null });
    const own = app.sleeveChoices(imp)[0];
    if (own) app.setTubeSleeve(imp, own.id);
  } else app.setTube(imp, {});
  app.commitHistory();
};
const field = (el: HTMLInputElement, key: 'inner' | 'outer' | 'height' | 'offset', lo: number, hi: number) =>
  (el.onchange = () => {
    const imp = app.selectedImplant();
    if (!imp?.tube) return;
    app.setTube(imp, { [key]: clampNum(el.value, lo, hi, imp.tube[key]) });
    app.commitHistory();
  });
field(inner, 'inner', 0.5, 20);
field(outer, 'outer', 1, 25);
field(height, 'height', 0.5, 30);
field(offset, 'offset', -10, 40);

const fmt = (v: number) => String(+v.toFixed(2));

// a calibration piece for this tube's seat (its sleeve's, or its bore), with this tube's wall and height
$('btn-tube-calibration').onclick = () => {
  const t = app.selectedImplant()?.tube;
  if (!t) return;
  const seat = { name: t.sleeve ? t.sleeve.name : `Bore Ø${+t.inner.toFixed(2)}`, seat: t.inner, outer: t.outer, height: t.height };
  loadGuideDesigner()
    .then((m) => m.calibration(seat))
    .catch(() => {});
};

/** Show the selected implant's tube. */
export function refreshTubeSection(sel: Implant) {
  // a pin's tube is measured from where the pin enters the bone
  $('tube-offset-label').textContent = sel.pin ? 'Entry → bottom' : 'Platform → bottom';
  $('tube-ref-word').textContent = sel.pin ? 'point where the pin enters the bone' : 'implant platform';
  $('tube-on-label').textContent = sel.pin ? 'Guide tube on this pin' : 'Guide tube on this implant';
  const t = sel.tube ?? null;
  on.checked = !!t;
  fields.classList.toggle('hidden', !t);
  const hits = t ? app.tubeCollisions(sel) : [];
  badge.classList.toggle('hidden', !hits.length);
  warn.classList.toggle('hidden', !hits.length);
  warn.textContent = collisionText(hits);
  if (!t) return;
  // the type: custom, or the sleeves that fit the implant's model (and a kept one that is not in the library here)
  const choices = app.sleeveChoices(sel);
  const sys = sel.lib ? findModel(sel.lib.id)?.system.name : null;
  let html = '<option value="custom">Custom tube</option>';
  if (choices.length) html += `<optgroup label="Sleeves: ${escapeHtml(sys ?? '')}">${choices.map((c) => `<option value="sleeve:${escapeHtml(c.id)}">${escapeHtml(c.sleeve.name)}</option>`).join('')}</optgroup>`;
  const kept = t.sleeve && !choices.some((c) => c.id === t.sleeve!.id) ? t.sleeve : null;
  if (kept) html += `<optgroup label="Library (not imported)"><option value="sleeve:${escapeHtml(kept.id)}">${escapeHtml(kept.name)}</option></optgroup>`;
  if (kind.innerHTML !== html) kind.innerHTML = html;
  kind.value = t.sleeve ? `sleeve:${t.sleeve.id}` : 'custom';
  kind.disabled = !choices.length && !t.sleeve;
  // a sleeve sets the seat and the height; its platform distances are a choice
  const sl = t.sleeve ?? null;
  inner.disabled = height.disabled = !!sl;
  $('tube-inner-label').textContent = sl ? 'Seat Ø' : 'Bore Ø';
  const offsets = app.sleeveOffsets(sel);
  offset.classList.toggle('hidden', !!sl && offsets.length > 0);
  offsetSel.classList.toggle('hidden', !sl || !offsets.length);
  if (sl && offsets.length) {
    const opts = offsets.map((o) => `<option value="${o}">${o}</option>`).join('');
    if (offsetSel.innerHTML !== opts) offsetSel.innerHTML = opts;
    offsetSel.value = String(t.offset);
  }
  sleeveInfo.classList.toggle('hidden', !sl);
  if (sl) sleeveInfo.textContent = `Sleeve ${sl.name}: bore Ø${sl.inner}, outer Ø${sl.outer}, ${sl.height} mm high – drawn as its own part. How tightly it fits its seat is set when the guide is exported (an offset on the seat's diameter).`;
  for (const [el, v] of [
    [inner, t.inner],
    [outer, t.outer],
    [height, t.height],
    [offset, t.offset],
  ] as const)
    if (document.activeElement !== el) el.value = fmt(v);
}
