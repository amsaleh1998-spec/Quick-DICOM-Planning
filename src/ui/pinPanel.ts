// Implants panel for an anchor pin (surgical guide): custom or a pin of the implant library (with its
// sleeve), its diameter, length and depth in bone, and what it comes too close to.

import type { Implant } from '../implant';
import { libraryPins } from '../implantLibrary';
import { pinWarningText } from '../guide/pins';
import { $, app, clampNum, escapeHtml } from './shell';

const box = $('pin-box');
const kind = $<HTMLSelectElement>('pin-kind');
const dia = $<HTMLInputElement>('pin-d');
const len = $<HTMLInputElement>('pin-l');
const depth = $<HTMLInputElement>('pin-depth');
const warn = $('pin-warn');

$('btn-add-pin').onclick = () => {
  if (!app.vol) return;
  if (app.placing && app.placingPin) {
    app.placing = null;
    app.placingPin = false;
    app.changed();
    return;
  }
  const sel = app.selectedImplant();
  app.startPlacing(sel ? app.implantJaw(sel) : 'lower', true);
};

const pin = () => {
  const p = app.selectedImplant();
  return p?.pin ? p : null;
};
kind.onchange = () => {
  const p = pin();
  if (!p) return;
  app.setPinLib(p, kind.value === 'custom' ? null : kind.value);
  app.commitHistory();
};
dia.onchange = () => {
  const p = pin();
  if (!p || p.pin!.lib) return;
  p.diameter = clampNum(dia.value, 0.5, 5, p.diameter);
  app.implantChanged(p, true);
};
len.onchange = () => {
  const p = pin();
  if (!p || p.pin!.lib) return;
  app.setLength(p.id, clampNum(len.value, 3, 40, p.length));
  app.setPinDepth(p, Math.min(p.pin!.depth, p.length));
  app.commitHistory();
};
depth.onchange = () => {
  const p = pin();
  if (!p) return;
  app.setPinDepth(p, clampNum(depth.value, 0.5, p.length, p.pin!.depth));
  app.commitHistory();
};

/** Show the pin section (and hide what only implants have) for the selected implant or pin. */
export function refreshPinSection(sel: Implant) {
  const isPin = !!sel.pin;
  box.classList.toggle('hidden', !isPin);
  document.querySelectorAll<HTMLElement>('#implant-edit .imp-only').forEach((el) => el.classList.toggle('hidden', isPin));
  $('imp-generic').classList.toggle('pin-hidden', isPin);
  if (!sel.pin) return;
  const pins = libraryPins();
  const groups = new Map<string, typeof pins>();
  for (const p of pins) groups.set(p.brand, [...(groups.get(p.brand) ?? []), p]);
  let html = '<option value="custom">Custom pin</option>';
  for (const [brand, list] of groups)
    html += `<optgroup label="Pins: ${escapeHtml(brand)}">${list.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.pin.name)} (Ø${p.pin.diameter} × ${p.pin.length})</option>`).join('')}</optgroup>`;
  const lib = sel.pin.lib;
  if (lib && !pins.some((p) => p.id === lib.id)) html += `<optgroup label="Library (not imported)"><option value="${escapeHtml(lib.id)}">${escapeHtml(lib.name)}</option></optgroup>`;
  if (kind.innerHTML !== html) kind.innerHTML = html;
  kind.value = lib ? lib.id : 'custom';
  dia.disabled = len.disabled = !!lib;
  for (const [el, v] of [
    [dia, sel.diameter],
    [len, sel.length],
    [depth, sel.pin.depth],
  ] as const)
    if (document.activeElement !== el) el.value = String(+v.toFixed(2));
  const w = app.pinWarnings(sel);
  warn.classList.toggle('hidden', !w.length);
  warn.textContent = pinWarningText(w);
}
