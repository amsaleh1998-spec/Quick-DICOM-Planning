// Implants panel → Guide tube: the cylinder of the surgical guide on the selected implant's axis –
// bore, outer diameter, height and its distance from the implant platform to its bottom end – and
// what it runs into (another tube, the scan it sits on, a neighbouring tooth).

import type { Implant } from '../implant';
import { collisionText } from '../guide/collisions';
import { $, app, clampNum } from './shell';

const on = $<HTMLInputElement>('tube-on');
const fields = $('tube-fields');
const inner = $<HTMLInputElement>('tube-inner');
const outer = $<HTMLInputElement>('tube-outer');
const height = $<HTMLInputElement>('tube-height');
const offset = $<HTMLInputElement>('tube-offset');
const warn = $('tube-warn');
const badge = $('tube-badge');

on.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp) return;
  app.setTube(imp, on.checked ? {} : null);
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

/** Show the selected implant's tube. */
export function refreshTubeSection(sel: Implant) {
  const t = sel.tube ?? null;
  on.checked = !!t;
  fields.classList.toggle('hidden', !t);
  const hits = t ? app.tubeCollisions(sel) : [];
  badge.classList.toggle('hidden', !hits.length);
  warn.classList.toggle('hidden', !hits.length);
  warn.textContent = collisionText(hits);
  if (!t) return;
  for (const [el, v] of [
    [inner, t.inner],
    [outer, t.outer],
    [height, t.height],
    [offset, t.offset],
  ] as const)
    if (document.activeElement !== el) el.value = fmt(v);
}
