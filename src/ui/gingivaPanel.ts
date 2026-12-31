// Scans → Align without teeth (an upper jaw; for quick planning): the scan of the upper gingiva on the CBCT (where gum meets air), the
// upper denture on the gingiva by its fitting surface, and the scans of the denture's session (the lower
// jaw, the bites) with it. Without a scan of the gingiva the denture's fitting surface is laid on the
// CBCT itself. The search runs in gingivaWorker.ts; one undo step.

import { Affine, apply, axisAngle, compose, fromRot, invert } from '../affine';
import type { Vec3 } from '../math';
import { SCAN_KINDS, Scan, ScanKind, guessJaw, scanNormals } from '../scans';
import type { GingivaInput, GingivaOutput } from '../gingivaWorker';
import { $, app, escapeHtml, setStatus } from './shell';
import { rail, setMode } from './layout';
import { scanTaker } from './scansPanel';

type Role = 'gingiva' | 'denture' | 'follow' | null;

const EDGE = 'the gum–air edge';
const gumSel = $<HTMLSelectElement>('gingiva-gum');
const denSel = $<HTMLSelectElement>('gingiva-denture');
const keep = $<HTMLInputElement>('gingiva-keep');

/** what the user chose; undefined: guessed from the names */
let gumPick: number | null | undefined;
let denPick: number | null | undefined;
const follow = new Map<number, boolean>();
let running: AbortController | null = null;

/** the tool is open in the Scans panel, in place of the list of scans */
let open = false;
/** it is worked on in ① Reorient; back to ② Plan from there when it was opened from Plan */
let fromPlan = false;
let openFor: unknown = null;
const gingivaToolShown = () => open && rail.current === 'scans' && rail.open;

function show(on: boolean) {
  const mode = on ? 'mpr' : fromPlan ? 'plan' : app.mode;
  fromPlan = on && app.mode === 'plan';
  open = on;
  // (aligned and checked on the axial, coronal and sagittal slices)
  if (app.mode !== mode) setMode(mode);
  rail.select('scans');
  app.changed();
}
$('btn-no-teeth').onclick = () => show(true);
$('btn-gingiva-back').onclick = () => show(false);

/** What a scan is, from its file name: UpperJawScan, UpperJawDentureScan, LowerJawScan, BiteScan … */
export function guessRole(name: string): Role {
  const n = name.toLowerCase();
  if (/wax|setup|set-up/.test(n)) return null;
  if (/bite|occlusion/.test(n)) return 'follow';
  if (/gingiv|\bgum|mucosa|edentul/.test(n)) return 'gingiva';
  const jaw = guessJaw(n);
  if (jaw === 'lower' || /antag/.test(n)) return 'follow';
  if (/dentur|prothes|prosthe/.test(n)) return 'denture';
  return jaw === 'upper' ? 'gingiva' : null;
}
const roleOf = (s: Scan): Role => (s.kind === 'denture' ? 'denture' : guessRole(s.fileName));

function chosen() {
  const byId = (id: number | null | undefined) => app.scans.find((s) => s.id === id) ?? null;
  const gum = gumPick === null ? null : (byId(gumPick) ?? app.scans.find((s) => roleOf(s) === 'gingiva' && s.id !== denPick) ?? null);
  const denture = denPick === null ? null : (byId(denPick) ?? app.scans.find((s) => s !== gum && roleOf(s) === 'denture') ?? null);
  const others = app.scans.filter((s) => s !== gum && s !== denture);
  // (a scan already aligned by itself is not moved unless asked to)
  const goes = (s: Scan) => follow.get(s.id) ?? (roleOf(s) === 'follow' && (!s.transform || s.placement?.method === 'copy'));
  // `lead`: what is laid on the CBCT; the rest follows it
  return { gum, denture, lead: gum ?? denture, others, followers: denture ? others.filter(goes) : [] };
}

// scans added while the tool is open go straight into it, named after what they are
scanTaker.take = (s) => {
  if (!gingivaToolShown()) return false;
  const role = guessRole(s.fileName);
  const lower = guessJaw(s.fileName) === 'lower';
  const [kind, name]: [ScanKind, string] | [] = role === 'gingiva' ? ['upper', 'Upper gingiva'] : role === 'denture' ? ['denture', 'Upper denture'] : role === 'follow' && !lower ? ['other', 'Bite'] : [];
  if (kind && name) {
    s.kind = kind;
    // (the denture's outline is told from the gingiva's in the slices)
    s.color = [...SCAN_KINDS.find((k) => k.kind === (kind === 'denture' ? 'waxup' : kind))!.color];
    s.name = name;
  }
  const base = s.name;
  for (let n = 2; app.scans.some((x) => x.name === s.name); n++) s.name = `${base} ${n}`;
  return true;
};
$('btn-gingiva-add').onclick = () => $('btn-scan-import').click();

gumSel.onchange = () => {
  gumPick = gumSel.value ? Number(gumSel.value) : null;
  app.changed();
};
denSel.onchange = () => {
  denPick = denSel.value ? Number(denSel.value) : null;
  app.changed();
};

function say(text: string, error = false) {
  const el = $('gingiva-msg');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
  el.classList.toggle('error-text', error);
}
function busy(what: string | null, f = 0) {
  $('gingiva-busy').classList.toggle('hidden', what === null);
  if (what) $('gingiva-busy-text').textContent = what;
  $('gingiva-progress').firstElementChild!.setAttribute('style', `width:${Math.round(f * 100)}%`);
}

/** (a very large CBCT is handed over at half its resolution: the edge is found on 0.3 mm as well) */
function cbct(): Pick<GingivaInput, 'dims' | 'spacing' | 'data'> {
  const { dims, spacing, data } = app.vol!;
  if (data.length < 1.2e8) return { dims, spacing, data };
  const d = dims.map((n) => n >> 1) as [number, number, number];
  const out = new Int16Array(d[0] * d[1] * d[2]);
  for (let z = 0, o = 0; z < d[2]; z++) for (let y = 0; y < d[1]; y++) for (let x = 0, i = 2 * dims[0] * (y + dims[1] * z); x < d[0]; x++, i += 2) out[o++] = data[i];
  return { dims: d, spacing: spacing.map((s) => s * 2) as Vec3, data: out };
}

function work(input: GingivaInput, signal: AbortSignal): Promise<GingivaOutput> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../gingivaWorker.ts', import.meta.url), { type: 'module' });
    signal.addEventListener('abort', () => (w.terminate(), reject(new Error('cancelled'))), { once: true });
    w.onmessage = (e: MessageEvent<{ progress?: number; what?: string; result?: GingivaOutput; error?: string }>) => {
      if (e.data.progress !== undefined) return busy(e.data.what!, e.data.progress);
      w.terminate();
      if (e.data.result) resolve(e.data.result);
      else reject(new Error(e.data.error));
    };
    w.onerror = (e) => (e.preventDefault(), w.terminate(), reject(new Error(e.message || 'The alignment could not be computed.')));
    w.postMessage(input);
  });
}

const surface = (s: Scan) => ({ pos: s.mesh.pos, idx: s.mesh.idx, nrm: scanNormals(s.mesh) });

/** `tune`: the gingiva from where it is; what lies on it goes along. */
async function run(tune = false) {
  const vol = app.vol;
  const { gum, denture, lead, followers } = chosen();
  if (!vol || !lead || running) return;
  const stay = !tune && keep.checked && !!gum?.transform && !!denture;
  const before = lead.transform;
  const my = (running = new AbortController());
  say('');
  busy(tune ? 'Fine-tuning…' : 'Looking for the gums in the CBCT…');
  app.changed();
  try {
    const out = await work({ ...cbct(), up: app.frame[2], gum: gum ? surface(gum) : undefined, gumAt: tune || stay ? lead.transform! : undefined, tune, denture: denture && !(tune && gum) ? surface(denture) : undefined }, my.signal);
    // (the CBCT or the scans may have changed meanwhile)
    if (app.vol !== vol || ![gum, denture, ...followers].every((s) => !s || app.scans.includes(s))) return;
    // a place where hardly any gum meets air is no place
    if (out.gum === null || (out.gum && out.gum.score < 0.3))
      return say(
        tune
          ? `${lead.name} does not lie near the edge of the gums here: move it closer first.`
          : `${gum ? 'The gingiva was' : 'The denture’s fitting surface was'} not found in this CBCT. It needs air against the palate and the ridge (mouth open or cotton rolls), and ${gum ? 'the whole palate in the scan' : 'the inside of the denture scanned'}. You can align it by points instead (Scans → Align…), then press “Fine-tune on the CBCT”.`,
        true,
      );
    app.commitHistory();
    if (out.gum) {
      lead.transform = out.gum.T;
      lead.placement = { method: 'auto', within05: out.gum.within05, target: EDGE };
    }
    let lost = false;
    if (tune) carry(compose(lead.transform!, invert(before!)), [gum && denture, ...followers]);
    else if (!gum) takeAlong(lead, followers);
    else if (denture) {
      const d = out.denture;
      lost = !d || d.within05 < 0.25;
      if (d && !lost) {
        denture.transform = compose(gum.transform!, d.T);
        denture.placement = { method: 'auto', within05: d.within05, target: 'the gingiva' };
        takeAlong(denture, followers);
      }
    }
    if (!tune) app.X = gumMiddle(lead);
    app.showScanContours = true;
    app.changed();
    app.commitHistory();
    if (lost) say('The gingiva is placed, but the denture’s fitting surface was not found on it. Is it the upper denture, with its inside scanned?', true);
    else if (out.gum && !out.gum.sure) say('This place fits the CBCT only loosely: check it in the slices, and adjust it by hand if needed.', true);
    else if (out.denture && !out.denture.sure) say('The denture fits the gingiva only loosely: check it in the slices.', true);
    setStatus(`${lead.name} aligned, for quick planning – check the outlines in the slices. Ctrl+Z undoes it.`);
  } catch (e) {
    if ((e as Error).message !== 'cancelled') {
      console.error(e);
      say((e as Error).message, true);
    }
  } finally {
    if (running === my) running = null;
    busy(null);
    app.changed();
  }
}
$('btn-gingiva-align').onclick = () => void run();
$('btn-gingiva-tune').onclick = () => void run(true);
$('btn-gingiva-cancel').onclick = () => running?.abort();

/** Scans of the denture's session take its place. */
function takeAlong(denture: Scan, scans: Scan[]) {
  for (const s of scans) {
    s.transform = denture.transform!.slice();
    s.placement = { method: 'copy', from: denture.name };
  }
}

/** Moves scans that lie on the gingiva by the same motion. */
function carry(M: Affine, scans: (Scan | null)[]) {
  for (const s of scans) if (s?.transform) s.transform = compose(M, s.transform);
}

function gumMiddle(s: Scan): Vec3 {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], q = [0, 0, 0];
  const P = s.mesh.pos;
  for (let i = 0; i < P.length; i += 30) {
    apply(s.transform!, P[i], P[i + 1], P[i + 2], q);
    for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], q[k])), (hi[k] = Math.max(hi[k], q[k]));
  }
  return lo.map((v, k) => (v + hi[k]) / 2) as Vec3;
}

$('gingiva-pad').onclick = (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const { gum, denture, lead, followers } = chosen();
  if (!b || !lead?.transform || running) return;
  const [k, dir] = (b.dataset.move ?? b.dataset.turn)!.split(',').map(Number);
  const ax = app.frame[k];
  let M: Affine;
  if (b.dataset.move) M = [1, 0, 0, ax[0] * dir * 0.25, 0, 1, 0, ax[1] * dir * 0.25, 0, 0, 1, ax[2] * dir * 0.25];
  else {
    const c = gumMiddle(lead);
    const sign = -dir * SCREEN[k];
    M = compose(fromRot(axisAngle(ax, (sign * 0.5 * Math.PI) / 180), c), [1, 0, 0, -c[0], 0, 1, 0, -c[1], 0, 0, 1, -c[2]]);
  }
  carry(M, [gum, denture, ...followers]);
  lead.placement = { ...(lead.placement ?? { method: 'auto' }), within05: undefined, target: undefined, adjusted: true };
  say('');
  app.changed();
};
/** the sagittal slice is looked at along its axis, the coronal and axial ones against it: which way ⟲ turns */
const SCREEN = [-1, 1, 1];

$('btn-gingiva-check').onclick = () => {
  const { lead } = chosen();
  if (!lead?.transform) return;
  if (app.mode !== 'mpr') setMode('mpr');
  rail.select('scans');
  app.X = gumMiddle(lead);
  app.showScanContours = true;
  app.changed();
};

const options = (list: Scan[], sel: Scan | null, none: string) =>
  `<option value="" ${sel ? '' : 'selected'}>${none}</option>` + list.map((s) => `<option value="${s.id}" ${s === sel ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('');
function setHtml(el: HTMLElement, html: string) {
  if (el.dataset.html === html) return false;
  el.dataset.html = html;
  el.innerHTML = html;
  return true;
}

export function refreshGingiva() {
  // (another CBCT: the list of scans, and nothing chosen)
  if (app.vol !== openFor) {
    openFor = app.vol;
    open = fromPlan = false;
    gumPick = denPick = undefined;
    follow.clear();
  }
  $('btn-no-teeth').toggleAttribute('disabled', !app.vol);
  $('scans-home').classList.toggle('hidden', open);
  $('gingiva-main').classList.toggle('hidden', !open);
  if (!open) return;
  const { gum, denture, lead, others, followers } = chosen();
  const n = app.scans.length;
  setHtml(gumSel, options(app.scans, gum, n ? 'Not scanned' : 'No scans yet'));
  setHtml(denSel, options(app.scans.filter((s) => s !== gum), denture, 'None'));
  gumSel.value = String(gum?.id ?? '');
  denSel.value = String(denture?.id ?? '');
  $('gingiva-follow-box').classList.toggle('hidden', !denture || !others.length);
  const box = $('gingiva-follow');
  if (setHtml(box, others.map((s) => `<label class="check small"><input type="checkbox" value="${s.id}" /> ${escapeHtml(s.name)}</label>`).join('')))
    for (const c of box.querySelectorAll('input')) c.onchange = () => (follow.set(Number(c.value), c.checked), app.changed());
  for (const c of box.querySelectorAll('input')) (c.checked = followers.some((s) => s.id === Number(c.value))), (c.disabled = !!running);
  $('gingiva-direct').classList.toggle('hidden', !!gum || !denture);
  $('gingiva-keep-row').classList.toggle('hidden', !gum?.transform || !denture);
  $('btn-gingiva-add').toggleAttribute('disabled', !app.vol || !!running);
  $('btn-gingiva-back').toggleAttribute('disabled', !!running);
  for (const el of [gumSel, denSel, keep]) el.disabled = !!running;
  const go = $('btn-gingiva-align');
  go.classList.toggle('hidden', !!running);
  go.toggleAttribute('disabled', !app.vol || !lead);
  go.title = !app.vol ? 'Open a CBCT first' : !lead ? 'Choose the scan of the gingiva or the denture first' : gum ? 'Places the gingiva on the CBCT, the denture on the gingiva and the other scans with the denture' : 'Places the denture on the CBCT by its fitting surface, and the other scans with it';
  for (const b of $('gingiva-hand').querySelectorAll('button')) b.disabled = !!running;
  $('gingiva-result').classList.toggle('hidden', !lead?.transform);
  if (!lead?.transform) return;
  const line = (s: Scan, good: number) => {
    const p = s.placement;
    const pct = p?.within05 != null && p.target ? Math.round(p.within05 * 100) : null;
    const text = pct !== null ? `${pct} % within 0.5 mm of ${p!.target}` : p?.adjusted ? 'adjusted by hand' : s.transform ? 'placed' : 'not placed';
    return `<li><b>${escapeHtml(s.name)}</b><span class="${pct !== null && pct < good ? 'poor' : 'muted'}">${text}</span></li>`;
  };
  const with_ = followers.filter((s) => s.transform);
  setHtml(
    $('gingiva-fits'),
    line(lead, 60) + (gum && denture ? line(denture, 40) : '') + (with_.length ? `<li><b>${with_.map((s) => escapeHtml(s.name)).join(', ')}</b><span class="muted">placed with the denture</span></li>` : ''),
  );
}
