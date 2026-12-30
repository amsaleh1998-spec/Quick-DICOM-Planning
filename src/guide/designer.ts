// The surgical guide designer (loaded when first opened: Testing → Surgical guide), in steps with Back and Next:
//   1 Model – what the guide sits on, the offset, the path of insertion (the passive model; the
//     undercuts follow the path's arrow live as it is dragged);
//   2 Tubes – the tubes and pins in the guide, the wall of the housing round each;
//   3 Supports – a frame guide's contact surfaces (teeth clicked, or painted), a shell guide's margin;
//   4 Build – bars (width, height, bars routed by hand), the shell's thickness; the guide is built;
//   5 Finish – inspection windows, freeform edits;
//   6 Export – the print-ready file, the calibration piece.
// The guide's shape is worked out by the engine (engine/design.ts → engine/field.ts); its heavy work
// runs in a worker (guideWorker.ts); what it computes is shown through app.guideView.

import type { App, GuideTool } from '../app';
import { Vec3, add, cross, dot, normalize, scale, sub } from '../math';
import { scanWorld } from '../scans';
import { isoSurface } from '../stl';
import { TriMesh } from './tubeMesh';
import { GuidePlan, GuideStroke, newGuidePlan, upgradeGuidePlan } from './guidePlan';
import { PassiveModel, quickUndercuts } from './engine/passive';
import { runGuideJob } from './guideClient';
import { GuideSpec, orientOutward } from './engine/field';
import { NONE, Terrain, fromFrame, maskMesh, terrainAt, toFrame } from './engine/terrain';
import { DesignInfo, DesignInput, HousingInput, archOf, designGuide, housingUV, suggestContacts, teethOf } from './engine/design';
import { MarginPoint, marginLine, suggestMargin } from './engine/margin';
import { toothAt } from './engine/teeth';
import { seatKey } from './engine/export';
import { ExportSource, SeatKind, showCalibration, showGuideExport } from './exportDialog';
import type { CalibrationSeat } from './engine/calibration';
import { exportHooks } from '../ui/save';
import { Implant, tubeEnds } from '../implant';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let app: App;
/** the panel is open (its tools are on in 3D) */
let panelOpen = false;

// ---- the steps ------------------------------------------------------------------------------------

const STEPS = 6;
let step = 0;
const stepTitle = (s: number, plan: GuidePlan) =>
  ['Model and path of insertion', 'Tubes and pins', plan.type === 'shell' ? 'Supports: the margin' : 'Supports: contact surfaces', 'Build and settings', 'Finishing', 'Export'][s];

function goStep(s: number) {
  step = Math.max(0, Math.min(STEPS - 1, s));
  setMode(null);
  app.changed();
}

// ---- what it sits on ----------------------------------------------------------------------------

interface BaseMesh {
  key: string;
  pos: Float32Array;
  idx: Uint32Array;
}
let baseCache: BaseMesh | null = null;

/** The bases a guide can sit on: aligned scans (jaws first), then segments with voxels. */
export function baseChoices(a: App): { kind: 'scan' | 'segment'; id: number; name: string }[] {
  const scans = a.scans.filter((s) => s.transform && s.kind !== 'waxup' && s.kind !== 'denture' && s.kind !== 'antagonist');
  scans.sort((x, y) => Number(y.kind === 'upper' || y.kind === 'lower') - Number(x.kind === 'upper' || x.kind === 'lower'));
  return [
    ...scans.map((s) => ({ kind: 'scan' as const, id: s.id, name: `Scan: ${s.name}` })),
    ...a.seg.segments.filter((g) => g.voxels > 0).map((g) => ({ kind: 'segment' as const, id: g.id, name: `Segment: ${g.name}` })),
  ];
}

/** The base's mesh (world): a scan's vertices, or a segment's surface (made once per segmentation version). */
async function baseMesh(plan: GuidePlan): Promise<BaseMesh | null> {
  const b = plan.base;
  if (!b) return null;
  if (b.kind === 'scan') {
    const s = app.scans.find((x) => x.id === b.id);
    const w = s ? scanWorld(s) : null;
    if (!s || !w) return null;
    const key = `scan${s.id}|${s.transform!.join(',')}|${s.mesh.pos.length}`;
    if (baseCache?.key !== key) baseCache = { key, pos: w.pos, idx: s.mesh.idx };
    return baseCache;
  }
  const g = app.seg.segmentById(b.id);
  if (!g) return null;
  const key = `seg${g.id}|${app.seg.version}`;
  if (baseCache?.key === key) return baseCache;
  const field = app.seg.segmentField(g, 1, 6e6);
  if (!field) return null;
  const m = await isoSurface(field);
  // (its triangles facing out, as a scan's do: the undercuts are told by which way they face)
  orientOutward(m.pos, m.idx);
  baseCache = { key, pos: m.pos, idx: m.idx };
  return baseCache;
}

/** The jaw the guide is for: its scan's, else its implants'. */
function jawOf(plan: GuidePlan): 'upper' | 'lower' {
  const s = plan.base?.kind === 'scan' ? app.scans.find((x) => x.id === plan.base!.id) : null;
  if (s?.kind === 'upper' || s?.kind === 'lower') return s.kind;
  const imp = app.implants.find((i) => i.tube) ?? app.implants[0];
  return imp ? app.implantJaw(imp) : 'lower';
}

/** The occlusal direction into the jaw: how a guide is seated without any tilt. */
const occlusalPath = (plan: GuidePlan): Vec3 => app.apicalDirection(jawOf(plan));

// ---- the passive model ----------------------------------------------------------------------------

export interface PassiveResult extends Omit<PassiveModel, 'H'> {
  key: string;
}
let passive: PassiveResult | null = null;
let passiveKey = '';
let busy: { stage: string; f: number } | null = null;
let message: { text: string; error: boolean } | null = null;
/** a new plan: suggest its supports once its passive model is there */
let suggestWhenReady = false;

/** The model behind the passive model's key: what it sits on and its settings. */
const passiveKeyOf = (plan: GuidePlan, base: BaseMesh) => JSON.stringify([base.key, plan.offset, plan.path, plan.h]);

function setBusy(stage: string | null, f = 0) {
  busy = stage === null ? null : { stage, f };
  showProgress();
}

/** Compute the passive model again when what it depends on changed (in the worker). */
async function updatePassive() {
  const plan = app.guidePlan;
  if (!plan || !plan.base) return clearPassive();
  const base = await baseMesh(plan);
  if (!base) {
    message = { text: 'What the guide sits on is not there (an aligned scan or a segment).', error: true };
    clearPassive();
    return;
  }
  if (!plan.path) plan.path = occlusalPath(plan);
  const key = passiveKeyOf(plan, base);
  if (key === passiveKey) return;
  passiveKey = key;
  setBusy('Passive model', 0);
  try {
    const pm = await runGuideJob<PassiveResult>(
      { type: 'passive', input: { pos: base.pos, idx: base.idx, path: plan.path, offset: plan.offset, h: plan.h, region: null } },
      (f, stage) => setBusy(stage, f),
    );
    if (key !== passiveKey) return; // (a newer one is on its way)
    passive = { ...pm, key };
    if (message?.error) message = null;
    passiveRange = rangeOf(passive.Hp);
    showPassive(base);
    if (suggestWhenReady) {
      suggestWhenReady = false;
      // (what was said about the path stays, the supports' word follows it)
      const said = message;
      if (plan.type === 'frame' && !plan.teeth.length && !plan.paint.length) suggestTheContacts(false);
      if (plan.type === 'shell' && plan.margin.length < 3) suggestTheMargin(false);
      if (said && !said.error && !message?.error) message = message ? { text: `${said.text} ${message.text}`, error: false } : said;
    }
    scheduleBuild();
  } catch (e) {
    if ((e as Error).message === 'replaced') return;
    passiveKey = '';
    message = { text: (e as Error).message, error: true };
  } finally {
    if (key === passiveKey) setBusy(null);
    app.changed();
  }
}

/** The passive model's box (world), and whether the 3D view has been framed on it since the workspace opened. */
let passiveBox: { lo: Vec3; hi: Vec3 } | null = null;
let framed = false;

/** Put the passive model, the undercuts and the arrow's anchor on show. */
function showPassive(base: BaseMesh) {
  const gv = app.guideView;
  if (!passive) return;
  gv.passive = passive.mesh;
  gv.undercuts = undercutMesh(base, passive.undercutTris);
  // the anchor of the path arrow: the middle of the model's top
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const P = passive.mesh.pos;
  for (let i = 0; i < P.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P[i + k]);
      hi[k] = Math.max(hi[k], P[i + k]);
    }
  passiveBox = { lo, hi };
  const c: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  // on top: as far along W as the model reaches
  const W = passive.frame.W;
  let top = -Infinity;
  for (let i = 0; i < P.length; i += 3) top = Math.max(top, (P[i] - c[0]) * W[0] + (P[i + 1] - c[1]) * W[1] + (P[i + 2] - c[2]) * W[2]);
  gv.anchor = add(c, scale(W, Math.max(0, top)));
  gv.version++;
}

/** The base's undercut triangles, lifted a hair along their normals (so they show over the scan). */
function undercutMesh(base: BaseMesh, tris: Uint8Array): TriMesh | null {
  const idx: number[] = [];
  for (let t = 0; t < tris.length; t++) if (tris[t]) idx.push(base.idx[t * 3], base.idx[t * 3 + 1], base.idx[t * 3 + 2]);
  return idx.length ? liftAlongNormals({ pos: base.pos, idx: Uint32Array.from(idx) }, 0.03) : null;
}

function liftAlongNormals(m: TriMesh, d: number): TriMesh {
  // only the vertices used, each moved along the normal of its triangles
  const map = new Map<number, number>();
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx = new Uint32Array(m.idx.length);
  for (let t = 0; t < m.idx.length; t += 3) {
    const a = m.idx[t] * 3, b = m.idx[t + 1] * 3, c = m.idx[t + 2] * 3;
    const n = normalize(cross(sub([m.pos[b], m.pos[b + 1], m.pos[b + 2]], [m.pos[a], m.pos[a + 1], m.pos[a + 2]]), sub([m.pos[c], m.pos[c + 1], m.pos[c + 2]], [m.pos[a], m.pos[a + 1], m.pos[a + 2]])));
    for (let j = 0; j < 3; j++) {
      const v = m.idx[t + j];
      let o = map.get(v);
      if (o === undefined) {
        o = pos.length / 3;
        map.set(v, o);
        pos.push(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]);
        nrm.push(0, 0, 0);
      }
      nrm[o * 3] += n[0];
      nrm[o * 3 + 1] += n[1];
      nrm[o * 3 + 2] += n[2];
      idx[t + j] = o;
    }
  }
  for (let i = 0; i < pos.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    for (let k = 0; k < 3; k++) pos[i + k] += (nrm[i + k] / l) * d;
  }
  return { pos: Float32Array.from(pos), idx };
}

function clearPassive() {
  passive = null;
  passiveBox = null;
  passiveKey = '';
  built = null;
  design = null;
  buildKey = inputsKey = '';
  const gv = app.guideView;
  gv.passive = gv.undercuts = gv.guide = gv.contact = gv.windows = null;
  gv.anchor = null;
  gv.version++;
}

/** The current passive model (for the guide's design and its tests). */
export const currentPassive = () => passive;

// ---- the guide: what goes in, building it -----------------------------------------------------------

/** The implants and pins whose tubes are in the guide: those chosen, else all with a tube in its jaw. */
export function guideMembers(a: App, plan: GuidePlan): Implant[] {
  const jaw = jawOf(plan);
  return a.implants.filter((i) => i.tube && (plan.members ? plan.members.includes(i.id) : a.implantJaw(i) === jaw));
}

/** The lowest and highest point of the passive model (for picking on it). */
let passiveRange: [number, number] = [0, 0];
function rangeOf(T: Terrain): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < T.H.length; i++) if (T.H[i] !== NONE) (lo = Math.min(lo, T.H[i])), (hi = Math.max(hi, T.H[i]));
  return [lo, hi];
}

/** Where the ray first meets the passive model from the guide's side (world), or null. */
export function pickPassive(o: Vec3, d: Vec3): Vec3 | null {
  if (!passive) return null;
  const fr = passive.frame, T = passive.Hp;
  const O = toFrame(fr, o), D = toFrame(fr, d);
  // the ray within the model's box
  let t0 = 0, t1 = 1e5;
  const lo = [T.u0, T.v0, passiveRange[0] - 1], hi = [T.u0 + (T.nu - 1) * T.h, T.v0 + (T.nv - 1) * T.h, passiveRange[1] + 1];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(D[k]) < 1e-12) {
      if (O[k] < lo[k] || O[k] > hi[k]) return null;
      continue;
    }
    let a = (lo[k] - O[k]) / D[k], b = (hi[k] - O[k]) / D[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
  }
  if (t0 > t1) return null;
  const f = (t: number) => {
    const H = terrainAt(T, O[0] + D[0] * t, O[1] + D[1] * t);
    return H === NONE ? NaN : O[2] + D[2] * t - H;
  };
  const step = T.h / 2;
  let prev = f(t0), tp = t0;
  for (let t = t0 + step; t <= t1 + step; t += step) {
    const v = f(t);
    if (prev > 0 && v <= 0) {
      let a = tp, b = t;
      for (let it = 0; it < 30; it++) {
        const m = (a + b) / 2;
        if (f(m) > 0) a = m;
        else b = m;
      }
      const tt = (a + b) / 2;
      return fromFrame(fr, O[0] + D[0] * tt, O[1] + D[1] * tt, O[2] + D[2] * tt);
    }
    prev = v;
    tp = t;
  }
  return null;
}

/** (u, v) of a world point in the passive model's frame. */
const uvOf = (p: Vec3): [number, number] => {
  const q = toFrame(passive!.frame, p);
  return [q[0], q[1]];
};

/** The tubes of the guide's members as housings (world), and the tubes that reach into the passive model. */
function housingsOf(plan: GuidePlan, pm: PassiveResult): { housings: HousingInput[]; intrusions: { name: string; depth: number }[] } {
  const fr = pm.frame, Hp = pm.Hp;
  const housings: HousingInput[] = [];
  const intrusions: { name: string; depth: number }[] = [];
  for (const imp of guideMembers(app, plan)) {
    const e = tubeEnds(imp);
    const t = imp.tube;
    if (!e || !t) continue;
    housings.push({ a: e.bottom, d: e.up, h: t.height, r: t.outer / 2, inner: t.inner / 2, key: seatKey(t.sleeve?.id, t.inner) });
    // its bottom rim against the passive model
    let deep = 0;
    const ax = normalize(cross(e.up, Math.abs(e.up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const ay = cross(e.up, ax);
    for (let k = 0; k <= 12; k++) {
      const a = (2 * Math.PI * k) / 12;
      const p = k === 12 ? e.bottom : add(e.bottom, add(scale(ax, (Math.cos(a) * t.outer) / 2), scale(ay, (Math.sin(a) * t.outer) / 2)));
      const q = toFrame(fr, p);
      const H = terrainAt(Hp, q[0], q[1]);
      if (H !== NONE) deep = Math.max(deep, H - q[2]);
    }
    if (deep > 0.05) intrusions.push({ name: imp.pin ? imp.name : `Implant ${imp.name}`, depth: deep });
  }
  return { housings, intrusions };
}

/** The design's input for the engine (in the passive model's frame). */
function designInput(plan: GuidePlan, pm: PassiveResult): DesignInput {
  const fr = pm.frame;
  const uv = (p: Vec3): [number, number] => {
    const q = toFrame(fr, p);
    return [q[0], q[1]];
  };
  return {
    kind: plan.type ?? 'frame',
    h: plan.h,
    fr,
    Hp: pm.Hp,
    arch: null,
    housings: housingsOf(plan, pm).housings,
    wall: plan.wall,
    teeth: plan.teeth.map((t) => {
      const [u, v] = uv(t.p);
      return { u, v, depth: t.depth };
    }),
    paint: plan.paint.map((s) => ({ pts: s.pts.map(uv), r: s.r, erase: s.erase })),
    contactThickness: plan.contactThickness,
    bar: plan.bar,
    crossBars: plan.crossBars.map((b) => b.map(uv)),
    margin: plan.margin.map((p) => toFrame(fr, p) as MarginPoint),
    thickness: plan.thickness,
    windows: plan.windows.map(uv),
    strokes: plan.strokes.map((st) => ({ mode: st.mode, pts: st.pts, r: st.r })),
  };
}

/** The design as last worked out (what the engine made of the plan), and its overlays. */
interface Design {
  key: string;
  spec: GuideSpec | null;
  info: DesignInfo | null;
  intrusions: { name: string; depth: number }[];
}
let design: Design | null = null;

/** Work the design out from the plan (on the page: quick), its contact surfaces and windows on show. */
function updateDesign(plan: GuidePlan, pm: PassiveResult): Design {
  const key = JSON.stringify([pm.key, inputsKeyOf(plan)]);
  if (design?.key === key) return design;
  const { intrusions } = housingsOf(plan, pm);
  let spec: GuideSpec | null = null, info: DesignInfo | null = null;
  if (plan.type) {
    const r = designGuide(designInput(plan, pm));
    info = r.info;
    const has = r.spec.tubes.length || r.spec.contact || (r.spec.margin && r.spec.margin.length >= 3);
    spec = has ? r.spec : null;
  }
  design = { key, spec, info, intrusions };
  const gv = app.guideView;
  gv.contact = info?.contact ? maskMesh(pm.Hp, pm.frame, info.contact, 0.06) : null;
  gv.windows = info?.windows ? maskMesh(pm.Hp, pm.frame, info.windows, 0.09) : null;
  gv.version++;
  return design;
}

/** The guide as last built. */
export interface BuiltGuide {
  key: string;
  pos: Float32Array;
  idx: Uint32Array;
  tag: Uint8Array;
  components: number;
  /** each piece's volume (mm³) */
  volumes: number[];
  spec: GuideSpec;
}
let built: BuiltGuide | null = null;
let buildKey = '';
/** the inputs the guide was last scheduled for (a cheap key: the plan, the passive model, the tubes) */
let inputsKey = '';
let buildTimer: ReturnType<typeof setTimeout> | undefined;
let buildBusy = false;
export const currentGuide = () => built;

function inputsKeyOf(plan: GuidePlan): string {
  const tubes = guideMembers(app, plan).map((i) => [i.id, i.center, i.axis, i.length, i.tube, i.pin?.depth]);
  const { exports: _e, ...rest } = plan;
  void _e;
  return JSON.stringify([passive?.key ?? '', rest, tubes]);
}

function scheduleBuild() {
  const plan = app.guidePlan;
  if (!plan || !passive) return;
  inputsKey = inputsKeyOf(plan);
  clearTimeout(buildTimer);
  buildTimer = setTimeout(() => void build(), 200);
}

async function build() {
  const plan = app.guidePlan;
  const gv = app.guideView;
  if (!plan || !passive) return;
  const pm = passive;
  const d = updateDesign(plan, pm);
  if (!d.spec) {
    built = null;
    buildKey = '';
    if (gv.guide) (gv.guide = null), gv.version++;
    app.changed();
    return;
  }
  const spec = d.spec;
  const key = JSON.stringify([pm.key, spec]);
  if (key === buildKey) return;
  buildKey = key;
  buildBusy = true;
  setBusy('Building the guide', 0);
  try {
    const r = await runGuideJob<{ pos: Float32Array; idx: Uint32Array; tag: Uint8Array; components: number; volumes: number[] }>(
      { type: 'build', spec, path: pm.path, Hp: pm.Hp },
      (f, stage) => setBusy(`Building the guide: ${stage.toLowerCase()}`, f),
    );
    if (key !== buildKey) return;
    built = { key, ...r, spec };
    gv.guide = { pos: r.pos, idx: r.idx };
    gv.version++;
    if (message?.error) message = null;
  } catch (e) {
    if ((e as Error).message === 'replaced') return;
    buildKey = '';
    message = { text: (e as Error).message, error: true };
  } finally {
    if (key === buildKey || !buildKey) {
      buildBusy = false;
      setBusy(null);
    }
    app.changed();
  }
}

/** What the panel says about the guide as built. */
function guideState(): { text: string; error: boolean } | null {
  const plan = app.guidePlan;
  if (!plan?.type || !passive) return null;
  if (!built) {
    if (buildBusy) return null;
    return { text: plan.type === 'frame' ? 'Click teeth for contact surfaces (step 3): the guide is built from them and the tubes.' : 'Suggest or draw the margin (step 3): the shell is built inside it.', error: false };
  }
  const parts: string[] = [];
  let error = false;
  if (built.components === 1) parts.push(`Guide built: one piece, ${Math.round(built.idx.length / 3).toLocaleString('en')} triangles.`);
  else {
    const v = [...built.volumes].map(Math.abs).sort((a, b) => b - a);
    parts.push(`The guide is in ${built.components} separate pieces (${v.map((x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} mm³`).join(', ')}) – add contact surfaces or a bar to join them.`);
    error = true;
  }
  return { text: parts.join(' '), error };
}

// ---- tools in 3D ------------------------------------------------------------------------------------

type Mode = 'teeth' | 'paint' | 'erase' | 'margin' | 'crossbar' | 'windows' | 'add' | 'remove' | 'smooth' | null;
let mode: Mode = null;
/** a margin being drawn point by point (when there is none), a bar being routed */
let marginDraft: Vec3[] | null = null;
let barDraft: Vec3[] | null = null;
let hoverPoint: Vec3 | null = null;

function setMode(m: Mode) {
  if (m !== mode) (marginDraft = null), (barDraft = null), (strokeDraft = null), (paintDraft = null);
  mode = m;
  if (m === 'margin' && (app.guidePlan?.margin.length ?? 0) < 3) marginDraft = [];
  if (m === 'crossbar') barDraft = [];
  app.changed();
}

/** Freeform: the brush's radius, the stroke being drawn; contact paint: its brush, the stroke being painted. */
let brush = 1.5;
let paintBrush = 1.5;
let strokeDraft: GuideStroke | null = null;
let paintDraft: { pts: Vec3[]; erase: boolean } | null = null;
const isBrush = (m: Mode): m is 'add' | 'remove' | 'smooth' => m === 'add' || m === 'remove' || m === 'smooth';

/** Where the ray first meets the built guide (world), or null. */
export function pickGuide(o: Vec3, d: Vec3): Vec3 | null {
  const g = app.guideView.guide;
  if (!g || !app.guideView.showGuide) return null;
  const P = g.pos, I = g.idx;
  let best = Infinity;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const sx = o[0] - P[a], sy = o[1] - P[a + 1], sz = o[2] - P[a + 2];
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (tt > 0 && tt < best) best = tt;
  }
  return best < Infinity ? add(o, scale(d, best)) : null;
}
const pickAny = (o: Vec3, d: Vec3) => pickGuide(o, d) ?? pickPassive(o, d);

/** The tooth (its label) under a world point on the passive model, or −1. */
function toothLabel(p: Vec3): number {
  if (!passive) return -1;
  const [u, v] = uvOf(p);
  return toothAt(passive.Hp, teethOf(passive.Hp), u, v)?.label ?? -1;
}

/** A plan change from a tool: undoable, the guide built again. */
function designChange(fn: (p: GuidePlan) => void) {
  const plan = app.guidePlan;
  if (!plan) return;
  fn(plan);
  app.commitHistory();
  scheduleBuild();
  app.changed();
}

/** A contact surface on each tooth next to the tubes (both sides along the arch). */
function suggestTheContacts(commit = true) {
  const plan = app.guidePlan;
  if (!plan || !passive) return;
  const pm = passive;
  const sites = housingsOf(plan, pm).housings.map((t) => housingUV(pm.frame, t));
  if (!sites.length) {
    message = { text: 'The guide has no tubes yet: give implants or pins a guide tube (Implants panel), or click teeth yourself.', error: true };
    return app.changed();
  }
  const pts = suggestContacts(pm.Hp, archOf(pm.Hp, null), sites);
  plan.teeth = pts.map(([u, v]) => ({ p: fromFrame(pm.frame, u, v, terrainAt(pm.Hp, u, v)), depth: plan.depth }));
  message = pts.length ? { text: `${pts.length} contact surface${pts.length === 1 ? '' : 's'} suggested: the tooth next to each tube on both sides.`, error: false } : { text: 'No teeth found next to the tubes: paint contact surfaces on the soft tissue instead.', error: true };
  if (commit) app.commitHistory();
  scheduleBuild();
  app.changed();
}

/** The suggested margin: along the arch, the set height below the cusps, the set teeth either side. */
function suggestTheMargin(commit = true) {
  const plan = app.guidePlan;
  if (!plan || !passive) return;
  const pm = passive;
  const arch = archOf(pm.Hp, null);
  const sites = housingsOf(plan, pm).housings.map((t) => housingUV(pm.frame, t));
  const m = arch ? suggestMargin(arch, pm.Hp, teethOf(pm.Hp), { below: plan.suggest.below, teeth: plan.suggest.teeth, sites }) : null;
  if (!m || m.length < 3) {
    message = { text: 'No margin could be suggested here: draw it on the model (Edit margin).', error: true };
    return app.changed();
  }
  plan.margin = m.map(([u, v, w]) => fromFrame(pm.frame, u, v, w));
  message = null;
  if (commit) app.commitHistory();
  scheduleBuild();
  app.changed();
}

/** The margin's point under the ray (-1: none). */
function marginPointAt(o: Vec3, d: Vec3): number {
  const m = app.guidePlan?.margin ?? [];
  let best = -1, bd = 1.2;
  m.forEach((p, i) => {
    const dd = rayPointDistance(o, d, p);
    if (dd < bd) (bd = dd), (best = i);
  });
  return m.length >= 3 ? best : -1;
}

/** The margin's line on the model between its points (world), for drawing. */
function marginLineWorld(m: Vec3[]): Vec3[] {
  if (!passive || m.length < 2) return m;
  const fr = passive.frame;
  const pts = marginLine(m.map((p) => toFrame(fr, p)), passive.Hp, 0.5).pts;
  return pts.filter((p) => p[2] !== NONE).map(([u, v, w]) => fromFrame(fr, u, v, w));
}

function finishDraft() {
  const plan = app.guidePlan;
  if (plan && mode === 'margin' && marginDraft && marginDraft.length >= 3) {
    const m = marginDraft;
    designChange((p) => (p.margin = m));
    marginDraft = null;
  } else if (plan && mode === 'crossbar' && barDraft && barDraft.length >= 2) {
    const b = barDraft;
    designChange((p) => p.crossBars.push(b));
    barDraft = [];
  }
  app.changed();
}

function onKey(e: KeyboardEvent) {
  if (!panelOpen) return;
  const draft = mode === 'margin' ? marginDraft : mode === 'crossbar' ? barDraft : null;
  if (!draft) return;
  if (e.key === 'Enter') finishDraft();
  else if (e.key === 'Escape') {
    if (mode === 'margin') marginDraft = (app.guidePlan?.margin.length ?? 0) < 3 ? [] : null;
    else barDraft = [];
    app.changed();
  } else if (e.key === 'Backspace' && draft.length) draft.pop(), app.changed();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A click with a tool on. */
function clickAt(o: Vec3, d: Vec3): boolean {
  const plan = app.guidePlan;
  if (!plan || !mode || !panelOpen || !passive) return false;
  if (isBrush(mode) || mode === 'paint' || mode === 'erase') return false;
  const p = pickPassive(o, d);
  if (!p) return false;
  if (mode === 'teeth' || mode === 'windows') {
    const label = toothLabel(p);
    const list = mode === 'teeth' ? plan.teeth.map((t) => t.p) : plan.windows;
    // a click on a tooth that has one takes it off
    const i = label >= 0 ? list.findIndex((q) => toothLabel(q) === label) : -1;
    if (i >= 0) designChange((pl) => (mode === 'teeth' ? pl.teeth.splice(i, 1) : pl.windows.splice(i, 1)));
    else if (label < 0) {
      message = { text: mode === 'teeth' ? 'No tooth there: paint a contact surface on the soft tissue instead.' : 'Windows go over teeth: click a tooth.', error: true };
      app.changed();
    } else {
      if (message?.error) message = null;
      designChange((pl) => (mode === 'teeth' ? pl.teeth.push({ p, depth: pl.depth }) : pl.windows.push(p)));
    }
    return true;
  }
  if (mode === 'crossbar' && barDraft) {
    // a click on the last point finishes the bar
    if (barDraft.length >= 2 && dist3(barDraft[barDraft.length - 1], p) < 1.5) return finishDraft(), true;
    barDraft.push(p);
    app.changed();
    return true;
  }
  if (mode === 'margin') {
    if (marginDraft) {
      if (marginDraft.length >= 3 && dist3(marginDraft[0], p) < 1.5) return finishDraft(), true;
      marginDraft.push(p);
      app.changed();
      return true;
    }
    // a click on the line puts a point there
    const m = plan.margin;
    let best = -1, bd = 1.5;
    for (let i = 0; i < m.length; i++) {
      const seg = marginLineWorld([m[i], m[(i + 1) % m.length]]);
      for (const q of seg) {
        const dd = rayPointDistance(o, d, q);
        if (dd < bd) (bd = dd), (best = i);
      }
    }
    if (best < 0) return false;
    designChange((pl) => pl.margin.splice(best + 1, 0, p));
    return true;
  }
  return false;
}

/** The margin's point being dragged. */
let marginDrag: { i: number; p: Vec3 } | null = null;

function drawDesign(o: CanvasRenderingContext2D, project: (w: Vec3) => [number, number] | null) {
  const plan = app.guidePlan;
  if (!plan) return;
  o.save();
  o.lineCap = o.lineJoin = 'round';
  // a stroke being drawn (freeform or contact paint), as wide on screen as its brush
  const stroke = strokeDraft ? { pts: strokeDraft.pts, r: strokeDraft.r, color: strokeDraft.mode === 'remove' ? 'rgba(255,120,110,0.7)' : strokeDraft.mode === 'smooth' ? 'rgba(160,200,255,0.7)' : 'rgba(246,238,214,0.75)' } : paintDraft ? { pts: paintDraft.pts, r: paintBrush, color: paintDraft.erase ? 'rgba(255,120,110,0.6)' : 'rgba(92,176,255,0.65)' } : null;
  if (stroke && stroke.pts.length) {
    const q = stroke.pts.map(project).filter((x): x is [number, number] => !!x);
    o.strokeStyle = stroke.color;
    const a = project(stroke.pts[0]);
    const b = project(add(stroke.pts[0], scale(app.view3d.screenRight(), stroke.r)));
    o.lineWidth = a && b ? Math.max(3, 2 * Math.hypot(b[0] - a[0], b[1] - a[1])) : 6;
    o.beginPath();
    q.forEach((x, i) => (i ? o.lineTo(x[0], x[1]) : o.moveTo(x[0], x[1])));
    if (q.length === 1) o.lineTo(q[0][0] + 0.1, q[0][1]);
    o.stroke();
  }
  const line = (pts: Vec3[], closed: boolean, color: string, dash: number[], width = 2) => {
    const q = pts.map(project);
    o.setLineDash(dash);
    o.strokeStyle = color;
    o.lineWidth = width;
    o.beginPath();
    let pen = false;
    for (const x of q) {
      if (!x) {
        pen = false;
        continue;
      }
      if (pen) o.lineTo(x[0], x[1]);
      else o.moveTo(x[0], x[1]), (pen = true);
    }
    if (closed && q[0] && pen) o.lineTo(q[0][0], q[0][1]);
    o.stroke();
    o.setLineDash([]);
  };
  const dots = (pts: Vec3[], color: string, r = 3.5) => {
    o.fillStyle = color;
    for (const p of pts) {
      const x = project(p);
      if (!x) continue;
      o.beginPath();
      o.arc(x[0], x[1], r, 0, Math.PI * 2);
      o.fill();
      o.lineWidth = 1.2;
      o.strokeStyle = '#1b1b1d';
      o.stroke();
    }
  };
  // the shell's margin: its line on the model, its points (in the supports step, and while editing)
  if (plan.type === 'shell' && (step === 2 || mode === 'margin')) {
    const m = marginDrag ? plan.margin.map((p, i) => (i === marginDrag!.i ? marginDrag!.p : p)) : plan.margin;
    if (m.length >= 3) {
      line(marginLineWorld([...m, m[0]]), false, mode === 'margin' ? '#ffd27a' : 'rgba(255,210,122,0.85)', [], 2.5);
      if (mode === 'margin') dots(m, '#ffd27a');
    }
    if (marginDraft?.length) {
      const pts = hoverPoint ? [...marginDraft, hoverPoint] : marginDraft;
      line(marginLineWorld(pts), false, '#ffd27a', [5, 4]);
      dots(marginDraft, '#ffd27a');
    }
  }
  // bars routed by hand: their points (the bars themselves are in the guide)
  if (step === 3) for (const b of plan.crossBars) line(b, false, 'rgba(246,238,214,0.6)', [3, 4], 1.5), dots(b, 'rgba(246,238,214,0.9)', 3);
  if (barDraft?.length) {
    const pts = hoverPoint ? [...barDraft, hoverPoint] : barDraft;
    line(pts, false, '#f6eed6', [5, 4]);
    dots(barDraft, '#f6eed6');
  }
  o.restore();
}

// ---- the path of insertion in 3D: an arrow with a handle --------------------------------------------

const ARROW = 18; // mm from the anchor to the handle
let dragPath: Vec3 | null = null;
/** live undercuts while the arrow is dragged: the last direction shown, when it was worked out */
let liveAt = 0;
let livePath: Vec3 | null = null;

function tilt(plan: GuidePlan, p = plan.path): number {
  const occ = occlusalPath(plan);
  return (Math.acos(Math.min(1, Math.max(-1, dot(p ?? occ, occ)))) * 180) / Math.PI;
}

/** The undercuts along the path being dragged (a coarse quick look; the passive model's follow on release). */
function liveUndercuts() {
  if (!dragPath || !baseCache || dragPath === livePath) return;
  const now = performance.now();
  if (now - liveAt < 90) {
    setTimeout(liveUndercuts, 100);
    return;
  }
  const t0 = performance.now();
  const r = quickUndercuts(baseCache.pos, baseCache.idx, dragPath);
  livePath = dragPath;
  app.guideView.undercuts = undercutMesh(baseCache, r.tris);
  liveArea = r.area;
  app.guideView.version++;
  // (how long it took sets how often: never more than about a third of the time)
  liveAt = performance.now() + 2 * (performance.now() - t0);
  app.requestRender();
}
let liveArea: number | null = null;

const tool: GuideTool = {
  active: () => panelOpen && mode !== null,
  down(o, d) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !panelOpen) return false;
    // a point of the margin: dragged
    if (mode === 'margin' && !marginDraft) {
      const i = marginPointAt(o, d);
      if (i >= 0) {
        marginDrag = { i, p: plan.margin[i] };
        return true;
      }
    }
    if (step === 0 && gv.anchor && rayPointDistance(o, d, add(gv.anchor, scale(plan.path, -ARROW))) <= 2.2) {
      dragPath = plan.path;
      livePath = plan.path;
      return true;
    }
    // a freeform stroke starts on the guide (or on the passive model, to add where there is none)
    if (isBrush(mode)) {
      const p = mode === 'add' ? pickAny(o, d) : pickGuide(o, d);
      if (!p) return false;
      strokeDraft = { mode, pts: [p], r: brush };
      app.requestRender();
      return true;
    }
    // contact paint, on the model
    if (mode === 'paint' || mode === 'erase') {
      const p = pickPassive(o, d);
      if (!p) return false;
      paintDraft = { pts: [p], erase: mode === 'erase' };
      app.requestRender();
      return true;
    }
    return false;
  },
  move(o, d) {
    if (strokeDraft) {
      const p = strokeDraft.mode === 'add' ? pickAny(o, d) : pickGuide(o, d);
      if (p && dist3(p, strokeDraft.pts[strokeDraft.pts.length - 1]) >= Math.max(0.2, strokeDraft.r / 3)) strokeDraft.pts.push(p);
      app.requestRender();
      return;
    }
    if (paintDraft) {
      const p = pickPassive(o, d);
      if (p && dist3(p, paintDraft.pts[paintDraft.pts.length - 1]) >= Math.max(0.2, paintBrush / 3)) paintDraft.pts.push(p);
      app.requestRender();
      return;
    }
    if (marginDrag) {
      const p = pickPassive(o, d);
      if (p) marginDrag.p = p;
      app.requestRender();
      return;
    }
    const gv = app.guideView;
    if (!dragPath || !gv.anchor) return;
    // the handle on the sphere around the anchor (the nearest point when the ray misses it)
    const c = gv.anchor;
    const t = dot(sub(c, o), d);
    const q = add(o, scale(d, t));
    const dist = Math.hypot(...sub(q, c));
    let hit = q;
    if (dist < ARROW) hit = add(q, scale(d, -Math.sqrt(ARROW * ARROW - dist * dist)));
    const W = normalize(sub(hit, c));
    // within 45° of the occlusal direction
    const occ = occlusalPath(app.guidePlan!);
    if (dot(W, occ) > -Math.cos(Math.PI / 4)) return;
    dragPath = scale(W, -1);
    liveUndercuts();
    app.requestRender();
  },
  up() {
    const plan = app.guidePlan;
    if (strokeDraft) {
      const s = strokeDraft;
      strokeDraft = null;
      designChange((p) => p.strokes.push(s));
      return;
    }
    if (paintDraft) {
      const s = paintDraft;
      paintDraft = null;
      designChange((p) => p.paint.push({ pts: s.pts, r: paintBrush, erase: s.erase }));
      return;
    }
    if (marginDrag) {
      const m = marginDrag;
      marginDrag = null;
      if (plan && plan.margin[m.i] !== m.p) designChange((p) => (p.margin[m.i] = m.p));
      app.changed();
      return;
    }
    if (plan && dragPath && dragPath !== plan.path) {
      plan.path = dragPath;
      app.commitHistory();
      void updatePassive();
    }
    dragPath = null;
    livePath = null;
    liveArea = null;
    app.changed();
  },
  click: (o, d) => clickAt(o, d),
  rightClick(o, d) {
    // a right click on a point of the margin removes it (a margin keeps three)
    const plan = app.guidePlan;
    if (!plan || mode !== 'margin' || marginDraft || plan.margin.length <= 3) return;
    const i = marginPointAt(o, d);
    if (i < 0) return;
    designChange((p) => p.margin.splice(i, 1));
  },
  hover(o, d) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !panelOpen) return null;
    if (step === 0 && gv.anchor && rayPointDistance(o, d, add(gv.anchor, scale(plan.path, -ARROW))) <= 2.2) return 'grab';
    if (!mode) return null;
    if (isBrush(mode)) return (mode === 'add' ? pickAny(o, d) : pickGuide(o, d)) ? 'crosshair' : null;
    if (mode === 'margin' && !marginDraft && plan.margin.some((p) => rayPointDistance(o, d, p) < 1.2)) return 'move';
    const p = pickPassive(o, d);
    if (marginDraft?.length || barDraft?.length) {
      hoverPoint = p;
      app.requestRender();
    }
    return p ? 'crosshair' : null;
  },
  draw(o, project) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !panelOpen) return;
    drawDesign(o, project);
    if (step !== 0 || !gv.anchor) return;
    const path = dragPath ?? plan.path;
    const a = project(gv.anchor), h = project(add(gv.anchor, scale(path, -ARROW)));
    if (!a || !h) return;
    o.save();
    o.strokeStyle = '#7cc4ff';
    o.fillStyle = '#7cc4ff';
    o.lineWidth = 2.5;
    o.beginPath();
    o.moveTo(h[0], h[1]);
    o.lineTo(a[0], a[1]);
    o.stroke();
    // the head, at the anchor: the guide moves this way as it is seated
    const ang = Math.atan2(a[1] - h[1], a[0] - h[0]);
    o.beginPath();
    o.moveTo(a[0], a[1]);
    o.lineTo(a[0] - 11 * Math.cos(ang - 0.4), a[1] - 11 * Math.sin(ang - 0.4));
    o.lineTo(a[0] - 11 * Math.cos(ang + 0.4), a[1] - 11 * Math.sin(ang + 0.4));
    o.closePath();
    o.fill();
    o.beginPath();
    o.arc(h[0], h[1], 7, 0, Math.PI * 2);
    o.fillStyle = 'rgba(20,24,30,0.9)';
    o.fill();
    o.lineWidth = 2;
    o.stroke();
    o.font = '12px system-ui, sans-serif';
    o.fillStyle = '#cfe7ff';
    const live = dragPath && liveArea !== null ? ` · ${Math.round(liveArea)} mm² undercut` : '';
    o.fillText(`path of insertion · ${tilt(plan, path).toFixed(1)}°${live}`, h[0] + 11, h[1] - 8);
    o.restore();
  },
};

function rayPointDistance(o: Vec3, d: Vec3, p: Vec3): number {
  const t = Math.max(0, dot(sub(p, o), d));
  return Math.hypot(...sub(add(o, scale(d, t)), p));
}

// ---- the panel ------------------------------------------------------------------------------------

function showProgress() {
  const row = $('guide-progress-row');
  row.classList.toggle('hidden', !busy);
  if (busy) {
    $('guide-progress-text').textContent = `${busy.stage}…`;
    ($('guide-progress').firstElementChild as HTMLElement).style.width = `${Math.round(busy.f * 100)}%`;
  }
}

/** A change to what the passive model is made of: computed again. */
function changePlan(fn: (p: GuidePlan) => void) {
  const plan = app.guidePlan;
  if (!plan) return;
  fn(plan);
  app.commitHistory();
  void updatePassive();
  app.changed();
}

/** Start: a new plan of that type on the first base there is, with the suggested path. */
async function start(type: 'frame' | 'shell') {
  const choices = baseChoices(app);
  if (!choices.length) {
    $('guide-start-note').textContent = 'First align an intraoral scan of the jaw (Scans panel), or make a segment of it: the guide sits on it.';
    return;
  }
  const plan = newGuidePlan();
  plan.base = { kind: choices[0].kind, id: choices[0].id };
  plan.type = type;
  app.guidePlan = plan;
  plan.path = occlusalPath(plan);
  step = 0;
  suggestWhenReady = true;
  app.commitHistory();
  app.changed();
  await suggest();
}

/** Suggest a path of insertion (the least undercut near the occlusal direction). */
async function suggest() {
  const plan = app.guidePlan;
  if (!plan) return;
  const base = await baseMesh(plan);
  if (!base) return void updatePassive();
  setBusy('Finding a path of insertion', 0);
  try {
    const r = await runGuideJob<{ path: Vec3; area: number; startArea: number }>({ type: 'suggest', pos: base.pos, idx: base.idx, start: occlusalPath(plan), region: null });
    plan.path = r.path;
    const t = tilt(plan);
    message = {
      text:
        r.startArea < 0.5
          ? 'Path of insertion suggested: the occlusal direction, which leaves no undercut.'
          : t < 0.05
            ? 'Path of insertion suggested: the occlusal direction (no direction within 25° leaves less undercut).'
            : // relative: the search's coarse estimate, not the passive model's own figure shown above
              `Path of insertion suggested: ${t.toFixed(1)}° from the occlusal direction – about ${Math.round(100 * (1 - r.area / r.startArea))} % less undercut than straight along it.`,
      error: false,
    };
    app.commitHistory();
  } catch (e) {
    if ((e as Error).message !== 'replaced') message = { text: (e as Error).message, error: true };
  } finally {
    setBusy(null);
  }
  await updatePassive();
}

function bindPanel() {
  $('btn-guide-start-frame').onclick = () => void start('frame');
  $('btn-guide-start-shell').onclick = () => void start('shell');
  $('btn-guide-export').onclick = () => exportGuide();
  $('btn-guide-calibration').onclick = () => calibration();
  $('btn-guide-delete').onclick = () => {
    app.guidePlan = null;
    clearPassive();
    app.commitHistory();
    app.changed();
  };
  // the steps
  $('guide-steps').onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-step]');
    if (b) goStep(Number(b.dataset.step));
  };
  $('btn-guide-back').onclick = () => goStep(step - 1);
  $('btn-guide-next').onclick = () => goStep(step + 1);
  // 1 model and path
  $<HTMLSelectElement>('guide-base').onchange = (e) => {
    const [kind, id] = (e.target as HTMLSelectElement).value.split(':');
    changePlan((p) => {
      p.base = { kind: kind as 'scan' | 'segment', id: Number(id) };
      p.path = occlusalPath(p);
    });
  };
  $<HTMLInputElement>('guide-offset').onchange = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v)) changePlan((p) => (p.offset = Math.max(0, Math.min(1, v))));
  };
  $<HTMLSelectElement>('guide-h').onchange = (e) => changePlan((p) => (p.h = Number((e.target as HTMLSelectElement).value)));
  $('btn-guide-suggest').onclick = () => void suggest();
  $('btn-guide-occlusal').onclick = () => changePlan((p) => (p.path = occlusalPath(p)));
  $('btn-guide-view').onclick = () => {
    const f = app.view3d.viewDirection();
    changePlan((p) => {
      // looking at the jaw from where the guide comes: its direction is the view's
      p.path = dot(f, occlusalPath(p)) >= 0 ? f : scale(f, -1);
    });
  };
  $<HTMLInputElement>('guide-show-passive').onchange = (e) => {
    app.guideView.showPassive = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  $<HTMLInputElement>('guide-show-undercuts').onchange = (e) => {
    showUndercuts = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  // what is shown in 3D
  const show = (id: string, set: (v: boolean) => void) => {
    $<HTMLInputElement>(id).onchange = (e) => {
      set((e.target as HTMLInputElement).checked);
      app.changed();
    };
  };
  show('guide-show-guide', (v) => (app.guideView.showGuide = v));
  show('guide-show-model', (v) => (app.guideView.showBase = v));
  show('guide-show-cbct', (v) => (app.guideView.showCbct = v));
  show('guide-show-others', (v) => (app.guideView.showOthers = v));
  // numbers that are part of the design: each change builds the guide again
  const num = (id: string, lo: number, hi: number, set: (p: GuidePlan, v: number) => void) => {
    $<HTMLInputElement>(id).onchange = (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v) && v > 0) designChange((p) => set(p, Math.max(lo, Math.min(hi, v))));
    };
  };
  // 2 tubes
  $('guide-members').onchange = (e) => {
    const box = e.target as HTMLInputElement;
    const id = Number(box.dataset.id);
    designChange((p) => {
      const now = guideMembers(app, p).map((i) => i.id);
      p.members = box.checked ? [...new Set([...now, id])] : now.filter((x) => x !== id);
    });
  };
  num('guide-wall', 0.6, 3, (p, v) => (p.wall = v));
  // 3 supports
  const toggle = (id: string, m: Mode) => ($(id).onclick = () => setMode(mode === m ? null : m));
  toggle('btn-guide-teeth', 'teeth');
  toggle('btn-guide-paint', 'paint');
  toggle('btn-guide-erase', 'erase');
  toggle('btn-guide-margin', 'margin');
  $('btn-guide-suggest-contacts').onclick = () => suggestTheContacts();
  $('btn-guide-margin-suggest').onclick = () => suggestTheMargin();
  num('guide-depth', 0.5, 6, (p, v) => {
    // the depth of every tooth's contact surface (and of the next click's)
    p.depth = v;
    p.teeth = p.teeth.map((t) => ({ ...t, depth: v }));
  });
  num('guide-contact-t', 1, 4, (p, v) => (p.contactThickness = v));
  $<HTMLInputElement>('guide-brush-paint').onchange = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v > 0) paintBrush = Math.max(0.5, Math.min(4, v));
  };
  // the suggestion's settings suggest the margin again (one step to undo)
  $<HTMLInputElement>('guide-below').onchange = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (!app.guidePlan || !Number.isFinite(v) || v <= 0) return;
    app.guidePlan.suggest.below = Math.max(1, Math.min(8, v));
    suggestTheMargin();
  };
  $<HTMLSelectElement>('guide-cover').onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!app.guidePlan) return;
    app.guidePlan.suggest.teeth = v === 'all' ? 'all' : Number(v);
    suggestTheMargin();
  };
  $('guide-contact-info').onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-clear]');
    if (b?.dataset.clear === 'teeth') designChange((p) => (p.teeth = []));
    if (b?.dataset.clear === 'paint') designChange((p) => (p.paint = []));
  };
  $('guide-margin-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('button[data-clear]')) {
      designChange((p) => (p.margin = []));
      if (mode === 'margin') marginDraft = [];
    }
  };
  // 4 build
  num('guide-thickness', 1, 5, (p, v) => (p.thickness = v));
  num('guide-bar-w', 2, 8, (p, v) => (p.bar = { ...p.bar, width: v }));
  num('guide-bar-h', 1.5, 5, (p, v) => (p.bar = { ...p.bar, height: v }));
  toggle('btn-guide-crossbar', 'crossbar');
  $('guide-crossbars').onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-bar]');
    if (b) designChange((p) => p.crossBars.splice(Number(b.dataset.bar), 1));
  };
  // 5 finishing
  toggle('btn-guide-windows', 'windows');
  $('guide-window-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('button[data-clear]')) designChange((p) => (p.windows = []));
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#guide-main button[data-ftool]')) b.onclick = () => setMode(mode === b.dataset.ftool ? null : (b.dataset.ftool as Mode));
  $<HTMLInputElement>('guide-brush').onchange = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v > 0) brush = Math.max(0.5, Math.min(4, v));
  };
  $('guide-finish-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('button[data-clear]')) designChange((p) => (p.strokes = []));
  };
}

/** the "Undercuts" box (they are shown in the first step only) */
let showUndercuts = true;

/** Set up once (the module has loaded). */
export function initDesigner(a: App) {
  app = a;
  bindPanel();
  window.addEventListener('keydown', onKey, true);
  app.guideDesigner = { pick: pickPassive, guide: () => built, passive: () => passive };
  app.onGuideRestored = () => {
    if (app.guidePlan) {
      upgradeGuidePlan(app.guidePlan);
      void updatePassive();
    } else clearPassive();
  };
  if (app.guidePlan) {
    upgradeGuidePlan(app.guidePlan);
    void updatePassive();
  }
}

// ---- export --------------------------------------------------------------------------------------

/** The kinds of seat in the guide: one per library sleeve, one per custom bore Ø. */
function seatKinds(): SeatKind[] {
  const plan = app.guidePlan;
  if (!plan) return [];
  const out = new Map<string, SeatKind>();
  for (const imp of guideMembers(app, plan)) {
    const t = imp.tube!;
    const key = seatKey(t.sleeve?.id, t.inner);
    const k = out.get(key);
    if (k) k.users.push(imp.name);
    else
      out.set(key, {
        key,
        name: t.sleeve ? t.sleeve.name : `Bore Ø${+t.inner.toFixed(2)}`,
        kind: t.sleeve ? (imp.pin ? 'pin' : 'implant') : 'bore',
        nominal: t.inner,
        outer: t.outer,
        height: t.height,
        users: [imp.name],
      });
  }
  return [...out.values()];
}

const exportSource: ExportSource = {
  seats: seatKinds,
  busy: () => !!busy || buildBusy,
  current() {
    const plan = app.guidePlan;
    if (!plan || !passive || !built || busy || buildBusy) return null;
    // only the guide as it is now (not one built before the last change)
    const d = updateDesign(plan, passive);
    if (!d.spec || JSON.stringify([passive.key, d.spec]) !== built.key) return null;
    return { spec: built.spec, path: passive.path, Hp: passive.Hp, components: built.components };
  },
  record(r) {
    const plan = app.guidePlan;
    if (!plan) return;
    plan.exports = [...(plan.exports ?? []), r].slice(-10);
    app.commitHistory();
    app.changed();
  },
};

/** Export the guide for printing (the dialog with the seats' offsets). */
export const exportGuide = () => showGuideExport(app, exportHooks, exportSource);

/** A calibration piece: for this seat, or chosen in the dialog (the guide's seats first). */
export const calibration = (seat?: CalibrationSeat) => showCalibration(app, exportHooks, { seat, seats: seatKinds() });

// ---- the panel's refresh ----------------------------------------------------------------------------

const esc = (t: string) => t.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
function setHtml(id: string, html: string) {
  const el = $(id);
  if (el.innerHTML !== html) el.innerHTML = html;
}
const field = (id: string, v: number) => {
  const el = $<HTMLInputElement>(id);
  if (document.activeElement !== el) el.value = String(+v.toFixed(2));
};

/** The app's refresh: the panel's fields, its tools in 3D while it is open. */
export function refreshDesigner(open: boolean) {
  panelOpen = open;
  // the workspace opens framed on the model (once each time it opens: the user's view is kept after that)
  if (!app.guideWorkspace) framed = false;
  else if (!framed && passiveBox) {
    framed = true;
    app.view3d.fitBox(passiveBox.lo, passiveBox.hi, jawOf(app.guidePlan!) === 'upper');
  }
  app.guideTool = open ? tool : null;
  const plan = app.guidePlan;
  $('guide-start').classList.toggle('hidden', !!plan);
  $('guide-body').classList.toggle('hidden', !plan);
  // what it sits on changed under it (a scan aligned again, a segment grown): computed again
  if (plan?.base) {
    const b = plan.base;
    const s = b.kind === 'scan' ? app.scans.find((x) => x.id === b.id) : null;
    const k = b.kind === 'scan' ? (s?.transform ? `scan${s.id}|${s.transform.join(',')}|${s.mesh.pos.length}` : '') : `seg${b.id}|${app.seg.version}`;
    if (passive && baseCache && k !== baseCache.key && !busy) void updatePassive();
  }
  if (!open && mode) (mode = null), (marginDraft = barDraft = null);
  if (!plan) return;
  const gv = app.guideView;
  // the undercuts in the first step only (in the others they would hide the contact surfaces)
  const uc = showUndercuts && step === 0 && open;
  if (gv.showUndercuts !== uc) (gv.showUndercuts = uc), app.requestRender();
  $('guide-body').classList.toggle('kind-frame', plan.type !== 'shell');
  // the steps
  const done = [!!passive, guideMembers(app, plan).length > 0, plan.type === 'shell' ? plan.margin.length >= 3 : plan.teeth.length + plan.paint.length > 0, !!built, plan.windows.length + plan.strokes.length > 0, !!plan.exports?.length];
  for (const b of $('guide-steps').querySelectorAll<HTMLButtonElement>('button[data-step]')) {
    const s = Number(b.dataset.step);
    b.classList.toggle('active', s === step);
    b.classList.toggle('done', done[s] && s !== step);
    if (s === 2) b.lastChild!.textContent = plan.type === 'shell' ? 'Margin' : 'Supports';
  }
  for (const el of $('guide-body').querySelectorAll<HTMLElement>('.guide-step')) el.classList.toggle('on', Number(el.dataset.step) === step);
  $('guide-step-title').textContent = stepTitle(step, plan);
  $('guide-step-count').textContent = `Step ${step + 1} of ${STEPS}`;
  $<HTMLButtonElement>('btn-guide-back').disabled = step === 0;
  $<HTMLButtonElement>('btn-guide-next').disabled = step === STEPS - 1;
  // step 1
  const sel = $<HTMLSelectElement>('guide-base');
  const html = baseChoices(app)
    .map((c) => `<option value="${c.kind}:${c.id}">${c.name.replace(/[<>&]/g, '')}</option>`)
    .join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  if (plan.base) sel.value = `${plan.base.kind}:${plan.base.id}`;
  field('guide-offset', plan.offset);
  $<HTMLSelectElement>('guide-h').value = String(plan.h);
  $('guide-path-info').textContent = plan.path ? `– ${tilt(plan).toFixed(1)}° from the occlusal direction` : '';
  $('guide-undercut-area').textContent = passive ? (passive.undercutArea >= 0.5 ? `${Math.round(passive.undercutArea)} mm² of undercut blocked out along the path.` : 'No undercut along the path.') : '';
  $<HTMLInputElement>('guide-show-passive').checked = gv.showPassive;
  $<HTMLInputElement>('guide-show-undercuts').checked = showUndercuts;
  // what is shown
  $<HTMLInputElement>('guide-show-guide').checked = gv.showGuide;
  $<HTMLInputElement>('guide-show-model').checked = gv.showBase;
  $<HTMLInputElement>('guide-show-cbct').checked = app.cbct3dShown();
  $<HTMLInputElement>('guide-show-others').checked = gv.showOthers;
  // the design as the engine sees it (the overlays follow it)
  const d = passive ? updateDesign(plan, passive) : null;
  refreshTubes(plan, d);
  refreshSupports(plan, d);
  refreshBuild(plan, d);
  refreshFinish(plan, d);
  refreshExport(plan);
  const st = $('guide-status');
  st.textContent = message?.text ?? '';
  st.classList.toggle('error-text', !!message?.error);
  const gs = guideState();
  const bs = $('guide-build-status');
  bs.textContent = step >= 3 ? (gs?.text ?? '') : '';
  bs.classList.toggle('error-text', !!gs?.error);
  showProgress();
  // the tubes moved, or something else the guide is made of changed (undo, a project): built again
  if (passive && inputsKeyOf(plan) !== inputsKey) scheduleBuild();
}

function refreshTubes(plan: GuidePlan, d: Design | null) {
  const members = new Set(guideMembers(app, plan).map((i) => i.id));
  const withTube = app.implants.filter((i) => i.tube);
  setHtml(
    'guide-members',
    withTube.length
      ? withTube
          .map((i) => `<label class="check small"><input type="checkbox" data-id="${i.id}"${members.has(i.id) ? ' checked' : ''} /> <span class="swatch" style="background:${i.pin ? '#b48cff' : '#ff925c'}"></span>${esc(i.pin ? i.name : `Implant ${i.name}`)} <span class="muted">– tube Ø${i.tube!.inner}/${i.tube!.outer}, ${i.tube!.height} mm</span></label>`)
          .join('')
      : '<span class="muted small">No guide tubes yet: give implants or pins a tube (Implants panel → Guide tube).</span>',
  );
  field('guide-wall', plan.wall);
  const notes = (d?.intrusions ?? []).map((t) => `<div class="error-text">The tube of ${esc(t.name)} reaches ${t.depth.toFixed(1)} mm into the passive model: the guide is cut there – raise the tube.</div>`);
  setHtml('guide-tube-notes', notes.join(''));
}

function refreshSupports(plan: GuidePlan, d: Design | null) {
  const frame = plan.type !== 'shell';
  $('guide-frame-supports').classList.toggle('hidden', !frame);
  $('guide-shell-supports').classList.toggle('hidden', frame);
  for (const [id, m] of [['btn-guide-teeth', 'teeth'], ['btn-guide-paint', 'paint'], ['btn-guide-erase', 'erase'], ['btn-guide-margin', 'margin'], ['btn-guide-crossbar', 'crossbar'], ['btn-guide-windows', 'windows']] as const) $(id).classList.toggle('active', mode === m);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#guide-main button[data-ftool]')) b.classList.toggle('active', mode === b.dataset.ftool);
  field('guide-depth', plan.depth);
  field('guide-contact-t', plan.contactThickness);
  field('guide-below', plan.suggest.below);
  $<HTMLSelectElement>('guide-cover').value = String(plan.suggest.teeth);
  const missed = d?.info?.missedTeeth.length ?? 0;
  const nt = plan.teeth.length, np = plan.paint.filter((p) => !p.erase).length;
  setHtml(
    'guide-contact-info',
    (nt ? `${nt} tooth contact surface${nt === 1 ? '' : 's'} <button data-clear="teeth" class="link-btn" title="Take every tooth's contact surface off (Ctrl+Z brings them back)">Remove</button>` : 'No teeth clicked yet.') +
      (plan.paint.length ? `<br>${np} painted stroke${np === 1 ? '' : 's'}${plan.paint.length > np ? `, ${plan.paint.length - np} rubbed out` : ''} <button data-clear="paint" class="link-btn" title="Remove the paint (Ctrl+Z brings it back)">Remove</button>` : '') +
      (missed ? `<br><span class="error-text">${missed} click${missed === 1 ? '' : 's'} found no tooth.</span>` : ''),
  );
  setHtml('guide-margin-info', plan.margin.length >= 3 ? `Margin: ${plan.margin.length} points on the model <button data-clear="margin" class="link-btn" title="Remove the margin (Ctrl+Z brings it back)">Remove</button>` : 'No margin yet: suggest one, or click round the teeth with Edit margin.');
  const hint = $('guide-tool-hint');
  hint.textContent =
    mode === 'teeth'
      ? `Click a tooth in 3D: its contact surface covers the top and wraps over the cusps ${plan.depth} mm down (never below its widest part along the path). Click it again to take it off.`
      : mode === 'paint' || mode === 'erase'
        ? `Drag over the model in 3D to ${mode === 'paint' ? 'paint contact surface (teeth or soft tissue)' : 'rub painted contact surface out'}. A drag that starts off the model turns the view.`
        : mode === 'margin'
          ? marginDraft
            ? 'Click points round the teeth on the model; click the first point again or press Enter to close the margin. Backspace takes the last point back, Esc starts again.'
            : 'Drag a point to move it, click the line to add a point, right-click a point to remove it. The line follows the model between the points.'
          : '';
  hint.classList.toggle('hidden', !hint.textContent);
}

function refreshBuild(plan: GuidePlan, d: Design | null) {
  field('guide-thickness', plan.thickness);
  field('guide-bar-w', plan.bar.width);
  field('guide-bar-h', plan.bar.height);
  setHtml('guide-crossbars', plan.crossBars.map((b, i) => `<li><span>Bar by hand ${i + 1} <span class="muted">· ${b.length} points</span></span><button data-bar="${i}" title="Remove this bar">✕</button></li>`).join(''));
  const hint = $('guide-build-hint');
  hint.textContent = mode === 'crossbar' ? 'Click points on the model where the bar runs (across the arch for a cross-arch bar); click the last point again, or press Enter, to finish. Esc starts again.' : '';
  hint.classList.toggle('hidden', !hint.textContent);
  const info = d?.info;
  const notes: string[] = [];
  if (info && plan.type === 'frame') {
    const name = (i: number) => {
      const m = guideMembers(app, plan)[i];
      return m ? esc(m.pin ? m.name : `Implant ${m.name}`) : `tube ${i + 1}`;
    };
    const nc = info.connectors.filter((c) => c.from >= 0).length;
    if (info.nodes.length) notes.push(`<div class="muted">${nc} bar${nc === 1 ? '' : 's'} along the arch join ${info.nodes.length} parts in order.</div>`);
    for (const i of info.loose) notes.push(`<div class="error-text">The housing of ${name(i)} is not joined to anything: add a contact surface next to it.</div>`);
    for (const i of info.oneSided) notes.push(`<div class="muted">The housing of ${name(i)} is held from one side only (the end of the frame): a contact surface beyond it braces it.</div>`);
  }
  setHtml('guide-design-notes', notes.join(''));
}

function refreshFinish(plan: GuidePlan, d: Design | null) {
  const nw = plan.windows.length, missed = d?.info?.missedWindows.length ?? 0;
  setHtml('guide-window-info', (nw ? `${nw} inspection window${nw === 1 ? '' : 's'} <button data-clear="windows" class="link-btn" title="Close every window (Ctrl+Z brings them back)">Remove</button>` : 'No inspection windows.') + (missed ? ` <span class="error-text">${missed} not over a tooth.</span>` : ''));
  const fh = $('guide-finish-hint');
  fh.textContent =
    mode === 'windows'
      ? 'Click a tooth in 3D: an opening over its top, to see that the guide is seated. Housings and the bars that hold them are never cut. Click it again to close it.'
      : isBrush(mode)
        ? `Drag over the guide in 3D to ${mode === 'add' ? 'add material (also on the model where there is no guide yet)' : mode === 'remove' ? 'take material away – tubes, bores and the drill’s way in stay' : 'smooth it'}. A drag that starts off the guide turns the view.`
        : '';
  fh.classList.toggle('hidden', !fh.textContent);
  const ns = plan.strokes.length;
  setHtml('guide-finish-info', ns ? `${ns} freeform edit${ns === 1 ? '' : 's'} (Ctrl+Z takes the last back) <button data-clear="strokes" class="link-btn" title="Remove every freeform edit">Remove all</button>` : 'No freeform edits.');
}

function refreshExport(plan: GuidePlan) {
  const seats = seatKinds();
  const rows = [
    `<div>${plan.type === 'shell' ? 'Shell guide' : 'Frame guide'} · ${guideMembers(app, plan).length} tube${guideMembers(app, plan).length === 1 ? '' : 's'} · ${seats.length} kind${seats.length === 1 ? '' : 's'} of seat</div>`,
    built ? `<div class="muted">${built.components === 1 ? 'One piece' : `${built.components} pieces`}, ${Math.round(built.idx.length / 3).toLocaleString('en')} triangles.</div>` : '<div class="muted">Not built yet.</div>',
    plan.exports?.length ? `<div class="muted">Last exported ${new Date(plan.exports[plan.exports.length - 1].date).toLocaleString()}.</div>` : '',
  ];
  setHtml('guide-summary', rows.join(''));
}
