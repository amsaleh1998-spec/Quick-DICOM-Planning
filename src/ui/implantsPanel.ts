// Implants panel: add buttons, the implant list, the selected implant (size, taper, parallel,
// abutment), defaults and the angle table.

import type { Jaw } from '../app';
import type { Implant } from '../implant';
import { toothOfName } from '../teeth';
import { archTeeth } from './archChart';
import { MAX_IMPLANT_LENGTH, MUA_HEIGHTS, apicalDiameterOf, isTapered, setApicalDiameter, setCoronalDiameter } from '../implant';
import { safetyText } from '../safety';
import { LibSystem, findModel, implantIndex, loadImplantIndex, modelId, nearestSize, preloadSystems, setOnMeshesLoaded } from '../implantLibrary';
import { $, EYE, EYE_OFF, app, clampNum, escapeHtml } from './shell';
import { chooseLibraryFile } from './libraryPanel';
import { refreshTubeSection } from './tubePanel';
import { refreshPinSection } from './pinPanel';

const placeButton = (jaw: Jaw) => () => {
  if (!app.vol) return;
  if (app.placing === jaw && !app.placingPin) {
    app.placing = null;
    app.changed();
  } else app.startPlacing(jaw);
};
$('btn-add-upper').onclick = placeButton('upper');
$('btn-add-lower').onclick = placeButton('lower');

const defD = $<HTMLInputElement>('def-d');
const defL = $<HTMLInputElement>('def-l');
defD.onchange = () => (app.defaultDiameter = clampNum(defD.value, 2, 8, 4));
const defTapered = $<HTMLInputElement>('def-tapered');
defTapered.onchange = () => (app.defaultTapered = defTapered.checked);
defL.onchange = () => (app.defaultLength = clampNum(defL.value, 4, MAX_IMPLANT_LENGTH, 10));
const impName = $<HTMLInputElement>('imp-name');
impName.oninput = () => {
  const imp = app.selectedImplant();
  // keep typing smooth: store as typed, empty is fixed up on blur
  if (imp) {
    imp.name = impName.value.slice(0, 40);
    app.changed();
  }
};
impName.onblur = () => {
  const imp = app.selectedImplant();
  if (imp) app.renameImplant(imp.id, impName.value);
};
impName.onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') impName.blur();
};

// ---- tooth chart: the arch of the implant's jaw, seen from occlusal; a tooth names the implant ----
const teethEl = $('imp-teeth');
let teethKey = '';
function renderTeeth(sel: Implant) {
  const jaw = app.implantJaw(sel);
  const current = toothOfName(sel.name);
  const taken = new Map<number, string>();
  for (const o of app.implants) {
    const t = toothOfName(o.name);
    if (o !== sel && t) taken.set(t, o.name);
  }
  const key = `${sel.id}|${jaw}|${current}|${[...taken.keys()].join()}`;
  if (key === teethKey) return;
  teethKey = key;
  $('imp-jaw').textContent = jaw === 'upper' ? 'Maxilla' : 'Mandible';
  // the arch seen from occlusal, front down for the mandible and up for the maxilla (src/ui/archChart.ts)
  const W = 240, H = 172;
  const parts = archTeeth(jaw, { x: 0, y: 0, w: W, h: H, rx: 88, ry: 112 }, (t) => {
    const state = t === current ? 'cur' : taken.has(t) ? 'taken' : 'free';
    return {
      cls: state,
      title: state === 'taken' ? `${taken.get(t)} is already at tooth ${t}` : state === 'cur' ? `Tooth ${t}` : `Tooth ${t}: name the implant ${t}`,
      focusable: state !== 'taken',
      pressed: state === 'cur',
    };
  });
  teethEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="false">${parts}</svg>`;
}
const pickTooth = (g: Element | null) => {
  const sel = app.selectedImplant();
  if (!g || !sel || g.classList.contains('taken')) return;
  app.renameImplant(sel.id, (g as HTMLElement).dataset.tooth!);
  app.commitHistory();
};
teethEl.addEventListener('click', (e) => pickTooth((e.target as Element).closest('.tooth')));
teethEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    pickTooth((e.target as Element).closest('.tooth'));
  }
});

const impD = $<HTMLInputElement>('imp-d');
const impTapered = $<HTMLInputElement>('imp-tapered');
const impAd = $<HTMLInputElement>('imp-ad');
impTapered.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp) return;
  // default taper: apex 1 mm narrower than the platform
  if (impTapered.checked) setApicalDiameter(imp, Math.round((imp.diameter - 1) * 10) / 10);
  else imp.apicalDiameter = null;
  app.implantChanged(imp, true);
};
impAd.oninput = () => {
  const imp = app.selectedImplant();
  if (!imp || impAd.value === '') return;
  setApicalDiameter(imp, clampNum(impAd.value, 1.5, imp.diameter, apicalDiameterOf(imp)));
  app.implantChanged(imp, true);
};
const impL = $<HTMLInputElement>('imp-l');
impD.oninput = () => {
  const imp = app.selectedImplant();
  if (imp && impD.value) {
    setCoronalDiameter(imp, clampNum(impD.value, 1, 10, imp.diameter));
    app.changed();
  }
};
impL.oninput = () => {
  const imp = app.selectedImplant();
  if (imp && impL.value) app.setLength(imp.id, clampNum(impL.value, 2, MAX_IMPLANT_LENGTH, imp.length));
};

// ---- implant library: brand / system / size ----------------------------------------------------

const MODEL_KEY = 'qdp.implantModel';
/** Three selects choosing Generic or a library model; `dims`: the nominal size to stay close to. */
function modelPicker(prefix: 'imp' | 'def', dims: () => { d: number; L: number }, apply: (id: string | null) => void) {
  const brandSel = $<HTMLSelectElement>(`${prefix}-brand`);
  const systemSel = $<HTMLSelectElement>(`${prefix}-system`);
  const sizeSel = $<HTMLSelectElement>(`${prefix}-size`);
  const row = $(`${prefix}-lib-row`);
  let shown = '\u0000';
  const systemOf = () => implantIndex()?.brands.find((b) => b.name === brandSel.value)?.systems.find((s) => s.name === systemSel.value) ?? null;
  const fillSystems = () => {
    const b = implantIndex()?.brands.find((x) => x.name === brandSel.value);
    systemSel.innerHTML = (b?.systems ?? []).map((s) => `<option>${escapeHtml(s.name)}</option>`).join('');
  };
  const fillSizes = (sys: LibSystem | null) => {
    if (!sys) return (sizeSel.innerHTML = '');
    // grouped by platform / line (NC, RC …) when the system has several
    const groups = [...new Set(sys.sizes.map((z) => z.prefix))];
    const opt = (z: LibSystem['sizes'][number]) => `<option value="${escapeHtml(z.label)}">${escapeHtml(groups.length > 1 ? z.label.replace(z.prefix + ' ', '') : z.label)}</option>`;
    sizeSel.innerHTML =
      groups.length > 1
        ? groups.map((g) => `<optgroup label="${escapeHtml(g || 'Standard')}">${sys.sizes.filter((z) => z.prefix === g).map(opt).join('')}</optgroup>`).join('')
        : sys.sizes.map(opt).join('');
  };
  const pick = () => {
    const sys = systemOf();
    if (!sys) return apply(null);
    apply(modelId(brandSel.value, sys.name, sizeSel.value));
  };
  brandSel.onchange = () => {
    if (brandSel.value === '__import') {
      // no library yet: the option leads to importing one
      brandSel.value = '';
      shown = '\u0000';
      return void chooseLibraryFile();
    }
    if (!brandSel.value) return apply(null);
    const brand = implantIndex()?.brands.find((x) => x.name === brandSel.value);
    if (brand) preloadSystems(brand.systems);
    fillSystems();
    const sys = systemOf();
    fillSizes(sys);
    if (sys) sizeSel.value = nearestSize(sys, dims().d, dims().L).label;
    pick();
  };
  systemSel.onchange = () => {
    const sys = systemOf();
    fillSizes(sys);
    if (sys) sizeSel.value = nearestSize(sys, dims().d, dims().L).label;
    pick();
  };
  sizeSel.onchange = pick;
  return {
    /** show a model (or generic) */
    set(id: string | null) {
      const ix = implantIndex();
      const key = `${id}|${ix ? (ix.library ?? 1) : 0}`; // a library update refills the lists
      row.classList.toggle('hidden', !id);
      if (key === shown) return;
      shown = key;
      brandSel.innerHTML =
        `<option value="">Generic</option>` +
        (ix ? ix.brands.map((b) => `<option>${escapeHtml(b.name)}</option>`).join('') : `<option value="__import">Import an implant library…</option>`);
      const f = id ? findModel(id) : null;
      // the brand's other systems load meanwhile: switching between them is instant
      if (f) preloadSystems(f.brand.systems);
      brandSel.value = f ? f.brand.name : '';
      if (f) {
        fillSystems();
        systemSel.value = f.system.name;
        fillSizes(f.system);
        sizeSel.value = f.size.label;
      }
    },
  };
}

const nominal = (id: string | null | undefined) => (id ? findModel(id)?.size : null);
const impPicker = modelPicker(
  'imp',
  () => {
    const imp = app.selectedImplant();
    const n = nominal(imp?.lib?.id);
    return n ? { d: n.d, L: n.L } : { d: imp?.diameter ?? 4, L: imp?.length ?? 10 };
  },
  (id) => {
    const imp = app.selectedImplant();
    if (!imp) return;
    app.applyModel(imp, id);
    // the model chosen last is the one new implants get
    setDefaultModel(id);
    app.implantChanged(imp, true);
  },
);
const defPicker = modelPicker(
  'def',
  () => {
    const n = nominal(app.defaultModel);
    return n ? { d: n.d, L: n.L } : { d: app.defaultDiameter, L: app.defaultLength };
  },
  (id) => {
    setDefaultModel(id);
    app.changed();
  },
);
function setDefaultModel(id: string | null) {
  app.defaultModel = id;
  try {
    if (id) localStorage.setItem(MODEL_KEY, id);
    else localStorage.removeItem(MODEL_KEY);
  } catch {
    /* not remembered */
  }
}
try {
  app.defaultModel = localStorage.getItem(MODEL_KEY);
} catch {
  /* none */
}
setOnMeshesLoaded(() => app.changed());
loadImplantIndex()
  .then(() => {
    // implants of an opened project start loading their meshes
    for (const imp of app.implants) if (imp.lib) app.applyModel(imp, imp.lib.id);
    app.changed();
  })
  .catch(() => {
    /* offline: generic implants only */
  });

// parallel placement
// the safety margin round the implants (a preference of this browser)
const safetyOn = $<HTMLInputElement>('safety-on');
const safetyMm = $<HTMLInputElement>('safety-mm');
safetyOn.onchange = () => app.setSafety({ on: safetyOn.checked });
safetyMm.onchange = () => {
  const v = parseFloat(safetyMm.value);
  if (Number.isFinite(v)) app.setSafety({ mm: v });
  safetyMm.value = String(app.safety.mm);
};
const placeParallel = $<HTMLInputElement>('place-parallel');
placeParallel.onchange = () => (app.placeParallel = placeParallel.checked);
const parallelTo = $<HTMLSelectElement>('parallel-to');
$('btn-parallel').onclick = () => {
  if (app.selectedId !== null && parallelTo.value) app.makeParallel(app.selectedId, Number(parallelTo.value));
};
$('btn-flip').onclick = () => app.selectedId !== null && app.flipImplant(app.selectedId);

// abutments
const impAxis = $<HTMLInputElement>('imp-axis');
impAxis.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp) return;
  imp.showProstheticAxis = impAxis.checked;
  app.changed();
};
const abType = $<HTMLSelectElement>('ab-type');
const abHeight = $<HTMLSelectElement>('ab-height');
const abRot = $<HTMLInputElement>('ab-rot');
abHeight.innerHTML = MUA_HEIGHTS.map((h) => `<option value="${h}">${h}</option>`).join('');
abHeight.value = '2';
// the choice: none, a generic MUA (by its angulation), or a library abutment of the implant's model
// ("lib:" + its id) – the library ones under their system's name, rebuilt for the selected implant
const genericOptions = abType.innerHTML;
let abOptionsKey = '';
function abutmentOptions(imp: Implant) {
  const choices = app.abutmentChoices(imp);
  // (a library abutment kept from a plan whose library is not here: still listed, by its name)
  const kept = imp.abutment?.lib && !choices.some((c) => c.id === imp.abutment!.lib!.id) ? imp.abutment.lib : null;
  const key = JSON.stringify([choices.map((c) => c.id), kept]);
  if (key === abOptionsKey) return;
  abOptionsKey = key;
  const system = imp.lib ? findModel(imp.lib.id)?.system.name : '';
  const opt = (id: string, name: string) => `<option value="lib:${escapeHtml(id)}">${escapeHtml(name)}</option>`;
  abType.innerHTML =
    genericOptions +
    (choices.length ? `<optgroup label="${escapeHtml(`Library: ${system}`)}">${choices.map((c) => opt(c.id, c.abutment.name)).join('')}</optgroup>` : '') +
    (kept ? `<optgroup label="Library (not imported)">${opt(kept.id, kept.name)}</optgroup>` : '');
}
abType.onchange = () => {
  const imp = app.selectedImplant();
  if (!imp) return;
  if (abType.value === 'none') app.setAbutment(imp, 'none');
  else {
    if (!imp.abutment) imp.showProstheticAxis = true; // adding an abutment shows its axis (can be switched off)
    if (abType.value.startsWith('lib:')) app.setAbutment(imp, { id: abType.value.slice(4) });
    else {
      const angle = Number(abType.value);
      imp.abutment = { angle, gingivalHeight: imp.abutment && !imp.abutment.lib ? imp.abutment.gingivalHeight : Number(abHeight.value), rotation: imp.abutment?.rotation ?? 0, lib: null };
    }
  }
  app.changed();
  // a choice is one step of its own (not merged with a change right after it)
  app.commitHistory();
};
abHeight.onchange = () => {
  const imp = app.selectedImplant();
  if (imp?.abutment && !imp.abutment.lib) {
    imp.abutment.gingivalHeight = Number(abHeight.value);
    app.changed();
    app.commitHistory();
  }
};
abRot.oninput = () => {
  const imp = app.selectedImplant();
  if (imp?.abutment) {
    imp.abutment.rotation = Number(abRot.value);
    app.changed();
  }
};
$('btn-ab-auto').onclick = () => app.selectedId !== null && app.autoAlignAbutment(app.selectedId);
$('btn-upright').onclick = () => app.selectedId !== null && app.uprightImplant(app.selectedId);
$('btn-deselect').onclick = () => app.selectImplant(null, false);
$('btn-delete').onclick = () => app.selectedId !== null && app.deleteImplant(app.selectedId);

const implantList = $('implant-list');
// eye / MUA toggles inside list entries (handled before the entry's own click = select)
for (const type of ['click', 'dblclick'] as const) {
  implantList.addEventListener(
    type,
    (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button.vis-btn');
      if (!btn) return;
      e.stopPropagation();
      e.preventDefault();
      if (type === 'dblclick') return;
      const id = Number(btn.dataset.id);
      const imp = app.implantById(id);
      if (!imp) return;
      if (btn.dataset.kind === 'ab') app.setAbutmentHidden(id, !imp.abutmentHidden);
      else app.setImplantHidden(id, !imp.hidden);
    },
    true,
  );
}
$('btn-show-all-implants').onclick = () => app.showAllImplants();
const listItems = new Map<number, HTMLLIElement>();

export function refreshImplantsPanel() {
  for (const jaw of ['upper', 'lower'] as Jaw[]) {
    const b = $(`btn-add-${jaw}`);
    const on = app.placing === jaw && !app.placingPin;
    b.textContent = on ? 'Click in a view… (Esc)' : `+ ${jaw === 'upper' ? 'Upper' : 'Lower'} implant`;
    b.classList.toggle('active', on);
  }
  const pinBtn = $('btn-add-pin');
  pinBtn.textContent = app.placing && app.placingPin ? 'Click where it enters the bone… (Esc)' : '+ Anchor pin';
  pinBtn.classList.toggle('active', !!app.placing && app.placingPin);
  if (document.activeElement !== defD) defD.value = String(app.defaultDiameter);
  defTapered.checked = app.defaultTapered;
  if (document.activeElement !== defL) defL.value = String(app.defaultLength);

  // update the list in place (keeps elements alive so double-click works)
  const seen = new Set<number>();
  app.implants.forEach((imp, idx) => {
    seen.add(imp.id);
    let li = listItems.get(imp.id);
    if (!li) {
      li = document.createElement('li') as HTMLLIElement;
      const id = imp.id;
      li.title = 'Click to select · double-click to rename';
      li.onclick = () => {
        const imp = app.implantById(id);
        const sl = imp && app.curves.length > 1 ? app.curveForImplant(imp) : null;
        if (sl) app.activateCurve(sl.id); // e.g. an upper implant shows the maxilla curve
        app.selectImplant(id, true);
      };
      li.ondblclick = () => {
        app.selectImplant(id, true);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            impName.focus();
            impName.select();
          }),
        );
      };
      listItems.set(id, li);
    }
    const ab = imp.abutment ? (imp.abutment.lib ? ` · ${imp.abutment.lib.name}` : ` · MUA ${imp.abutment.angle}°/${imp.abutment.gingivalHeight}`) : '';
    const dia = isTapered(imp) ? `Ø${imp.diameter.toFixed(1)}→${apicalDiameterOf(imp).toFixed(1)}` : `Ø${imp.diameter.toFixed(1)}`;
    const lim = app.nerveLimit();
    const near = app.nerveDistances(imp).some((x) => x.d < lim);
    const tubeHit = app.tubeCollisions(imp).length > 0;
    const pinWarn = imp.pin ? app.pinWarnings(imp) : [];
    const safe = app.safetyConflicts(imp);
    // a nerve inside the safety margin is told there (one ⚠, not two)
    const nerveInMargin = safe.some((w) => w.kind === 'nerve');
    const warn =
      (near && !nerveInMargin ? ` <span class="warn" title="Closer than ${lim} mm to the nerve">⚠</span>` : '') +
      (tubeHit ? ' <span class="warn" title="Its guide tube runs into something (see Guide tube)">⚠</span>' : '') +
      (pinWarn.length ? ` <span class="warn" title="${escapeHtml(pinWarn.map((w) => w.with).join(', '))}">⚠</span>` : '') +
      (safe.length ? ` <span class="warn safety-warn" title="${escapeHtml(`Inside the safety margin: ${safe.map((w) => w.with).join(', ')}`)}">⚠</span>` : '');
    const eye = `<button class="vis-btn${imp.hidden ? ' off' : ''}" data-id="${imp.id}" data-kind="imp" title="${imp.hidden ? 'Show' : 'Hide'} this implant">${imp.hidden ? EYE_OFF : EYE}</button>`;
    const muaBtn = imp.abutment
      ? `<button class="vis-btn mua${imp.abutmentHidden ? ' off' : ''}" data-id="${imp.id}" data-kind="ab" title="${imp.abutmentHidden ? 'Show' : 'Hide'} the abutment">${imp.abutment.lib ? 'AB' : 'MUA'}</button>`
      : '';
    const size = imp.pin
      ? `Ø${imp.diameter.toFixed(1)} × ${imp.length.toFixed(0)}, ${imp.pin.depth.toFixed(0)} in bone`
      : imp.lib
        ? imp.lib.id.split(' / ').slice(1).join(' ')
        : `${dia} × ${imp.length.toFixed(1)}`;
    const tag = imp.pin ? '<span class="pin-tag" title="Anchor pin">PIN</span>' : '';
    const html = `<span class="vis">${eye}${muaBtn}</span><span class="nm">${tag}${escapeHtml(imp.name)}${warn}</span><span class="dim">${escapeHtml(size)} · ${app.implantTilt(imp).toFixed(0)}°${imp.pin ? '' : ab}</span>`;
    if (li.innerHTML !== html) li.innerHTML = html;
    li.className = (imp.id === app.selectedId ? 'sel' : '') + (imp.hidden ? ' hidden-imp' : '');
    if (implantList.children[idx] !== li) implantList.insertBefore(li, implantList.children[idx] ?? null);
  });
  $('btn-show-all-implants').classList.toggle('hidden', !app.implants.some((i) => i.hidden || (i.abutment && i.abutmentHidden)));
  for (const [id, li] of listItems) {
    if (!seen.has(id)) {
      li.remove();
      listItems.delete(id);
    }
  }
  const sel = app.selectedImplant();
  $('implant-edit').classList.toggle('hidden', !sel);
  defPicker.set(app.defaultModel && findModel(app.defaultModel) ? app.defaultModel : null);
  $('def-generic').classList.toggle('hidden', !!(app.defaultModel && findModel(app.defaultModel)));
  if (sel) {
    impPicker.set(sel.lib?.id ?? null);
    $('imp-generic').classList.toggle('hidden', !!sel.lib);
    if (document.activeElement !== impName) impName.value = sel.name;
    renderTeeth(sel);
    if (document.activeElement !== impD) impD.value = sel.diameter.toFixed(1);
    const tapered = sel.apicalDiameter !== null;
    impTapered.checked = tapered;
    impAd.disabled = !tapered;
    impAd.max = String(sel.diameter);
    $('imp-ad-label').classList.toggle('muted', !tapered);
    if (document.activeElement !== impAd) impAd.value = apicalDiameterOf(sel).toFixed(1);
    if (document.activeElement !== impL) impL.value = sel.length.toFixed(1);
    const others = app.implants.filter((i) => i !== sel);
    const lines = [`Inclination ${app.implantTilt(sel).toFixed(1)}° from vertical`];
    if (sel.lib) {
      const ap = isTapered(sel) ? ` → apex Ø${apicalDiameterOf(sel).toFixed(2)}` : '';
      lines.unshift(`Body Ø${sel.diameter.toFixed(2)}${ap} · ${sel.length.toFixed(2)} mm in bone${sel.lib.top > 0.05 ? ` + ${sel.lib.top.toFixed(1)} mm above the platform` : ''}`);
    }
    if (sel.abutment) {
      const d = app.prostheticAxis(sel);
      const t = (Math.acos(Math.min(1, Math.abs(d[0] * app.frame[2][0] + d[1] * app.frame[2][1] + d[2] * app.frame[2][2]))) * 180) / Math.PI;
      lines.push(`Abutment axis ${t.toFixed(1)}° from vertical`);
    }
    const lim = app.nerveLimit();
    const nerveLines = app.nerveDistances(sel).map(
      ({ nerve, d }) =>
        `<div class="${d < lim ? 'warn' : ''}">${escapeHtml(nerve.name)}: ${d <= 0 ? 'touches the nerve!' : `${d.toFixed(1)} mm`}${d > 0 && d < lim ? ` (&lt; ${lim} mm)` : ''}</div>`,
    );
    const safeText = safetyText(app.safetyConflicts(sel), app.safety.mm);
    $('imp-info').innerHTML =
      lines.map((l) => `<div>${escapeHtml(l)}</div>`).join('') + nerveLines.join('') + (safeText ? `<div class="warn" id="imp-safety">${escapeHtml(safeText)}</div>` : '');
    // parallel-to options
    const prev = parallelTo.value;
    parallelTo.innerHTML = others.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('');
    if (others.some((o) => String(o.id) === prev)) parallelTo.value = prev;
    $('parallel-row').classList.toggle('hidden', !others.length);
    // abutment
    impAxis.checked = sel.showProstheticAxis;
    abutmentOptions(sel);
    const libAb = sel.abutment?.lib ?? null;
    abType.value = !sel.abutment ? 'none' : libAb ? `lib:${libAb.id}` : String(sel.abutment.angle);
    abHeight.disabled = !sel.abutment || !!libAb;
    $('ab-height-row').classList.toggle('hidden', !!libAb);
    if (sel.abutment && !libAb) abHeight.value = String(sel.abutment.gingivalHeight);
    const libInfo = $('ab-lib-info');
    libInfo.classList.toggle('hidden', !libAb);
    if (libAb)
      libInfo.textContent = app.abutmentFrame(sel)
        ? `${sel.abutment!.angle}° · GH ${sel.abutment!.gingivalHeight} mm · from the implant library`
        : 'Its implant library is not imported here: drawn as a generic MUA of the same angulation and height.';
    $('ab-rot-row').classList.toggle('hidden', !sel.abutment);
    if (sel.abutment && document.activeElement !== abRot) abRot.value = String(sel.abutment.rotation);
    $('ab-rot-val').textContent = sel.abutment ? `${sel.abutment.rotation}°` : '';
    refreshPinSection(sel);
    refreshTubeSection(sel);
  }
  placeParallel.checked = app.placeParallel;
  safetyOn.checked = app.safety.on;
  safetyMm.disabled = !app.safety.on;
  if (document.activeElement !== safetyMm) safetyMm.value = String(app.safety.mm);

  // angle table
  const rows = app.angleTable();
  $('angles-box').classList.toggle('hidden', !rows.length);
  const anyAb = rows.some((r) => r.abutment !== null);
  $('angle-table').innerHTML =
    `<tr><th>Implants</th><th>Angle</th>${anyAb ? '<th>Abutments</th>' : ''}</tr>` +
    rows
      .map(
        (r) =>
          `<tr><td>${escapeHtml(r.a.name.replace('Implant ', '#'))} – ${escapeHtml(r.b.name.replace('Implant ', '#'))}</td><td>${r.implant.toFixed(1)}°</td>${
            anyAb ? `<td>${r.abutment === null ? '–' : r.abutment.toFixed(1) + '°'}</td>` : ''
          }</tr>`,
      )
      .join('');
}
