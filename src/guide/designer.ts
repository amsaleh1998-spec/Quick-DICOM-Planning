// The surgical guide designer (loaded with the Guide panel): the passive model from what the guide
// sits on, the offset and the path of insertion; the guide's type and design; finishing. Its heavy
// work runs in a worker (src/guide/guideWorker.ts); what it computes is shown through app.guideView.

import type { App, GuideTool } from '../app';
import { Vec3, add, cross, dot, normalize, scale, sub } from '../math';
import { scanWorld } from '../scans';
import { isoSurface } from '../stl';
import { TriMesh } from './tubeMesh';
import { GuidePlan, GuideStroke, newGuidePlan } from './guidePlan';
import type { PassiveModel } from './engine/passive';
import { runGuideJob } from './guideClient';
import { BoreSpec, CylSpec, GuideSpec, orientOutward } from './engine/field';
import { NONE, Terrain, fromFrame, terrainAt, toFrame } from './engine/terrain';
import { FrameNode, areaNode, autoBars, barOver, padNode } from './engine/frame';
import { marginAround, tubeSupports } from './engine/shell';
import { seatKey } from './engine/export';
import { ExportSource, SeatKind, showCalibration, showGuideExport } from './exportDialog';
import type { CalibrationSeat } from './engine/calibration';
import { exportHooks } from '../ui/save';
import { Implant, tubeEnds } from '../implant';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let app: App;
/** the panel is open (its tools are on in 3D) */
let panelOpen = false;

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

/** Put the passive model, the undercuts and the arrow's anchor on show. */
function showPassive(base: BaseMesh) {
  const gv = app.guideView;
  if (!passive) return;
  gv.passive = passive.mesh;
  // the undercut triangles of the base, lifted a hair along their normals (so they show over the scan)
  const tris = passive.undercutTris;
  const idx: number[] = [];
  for (let t = 0; t < tris.length; t++) if (tris[t]) idx.push(base.idx[t * 3], base.idx[t * 3 + 1], base.idx[t * 3 + 2]);
  gv.undercuts = idx.length ? liftAlongNormals({ pos: base.pos, idx: Uint32Array.from(idx) }, 0.03) : null;
  // the anchor of the path arrow: the middle of the model's top
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const P = passive.mesh.pos;
  for (let i = 0; i < P.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P[i + k]);
      hi[k] = Math.max(hi[k], P[i + k]);
    }
  const c: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  // on top: as far along W as the model reaches
  const W = passive.frame.W;
  let top = -Infinity;
  for (let i = 0; i < P.length; i += 3) top = Math.max(top, (P[i] - c[0]) * W[0] + (P[i + 1] - c[1]) * W[1] + (P[i + 2] - c[2]) * W[2]);
  gv.anchor = add(c, scale(W, Math.max(0, top)));
  gv.version++;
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
  passiveKey = '';
  built = null;
  buildKey = inputsKey = '';
  const gv = app.guideView;
  gv.passive = gv.undercuts = gv.guide = null;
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

/** What the guide is made of, ready for the worker (null: nothing to build yet). */
interface BuildInput {
  spec: GuideSpec;
  /** tubes that reach into the passive model (the guide is cut there): name, how deep (mm) */
  intrusions: { name: string; depth: number }[];
}

function buildInput(plan: GuidePlan, pm: PassiveResult): BuildInput | null {
  if (!plan.type) return null;
  const fr = pm.frame, Hp = pm.Hp;
  const tubes: CylSpec[] = [], bores: BoreSpec[] = [], access: BoreSpec[] = [];
  const intrusions: BuildInput['intrusions'] = [];
  for (const imp of guideMembers(app, plan)) {
    const e = tubeEnds(imp);
    const t = imp.tube;
    if (!e || !t) continue;
    tubes.push({ a: e.bottom, d: e.up, h: t.height, r: t.outer / 2 });
    bores.push({ a: e.bottom, d: e.up, r: t.inner / 2, key: seatKey(t.sleeve?.id, t.inner) });
    access.push({ a: e.top, d: e.up, r: t.outer / 2 });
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
    if (deep > 0.05) intrusions.push({ name: imp.name, depth: deep });
  }
  const spec: GuideSpec = { kind: plan.type, h: plan.h, margin: null, thickness: plan.thickness, pads: [], areas: [], padThickness: plan.pad.thickness, bars: [], tubes, bores, access, strokes: [] };
  if (plan.type === 'frame') {
    spec.pads = plan.contacts.map((c) => ({ c: padNode(c, fr, Hp, 0), r: plan.pad.radius }));
    spec.areas = plan.areas.filter((a) => a.length >= 3).map((a) => a.map((p) => toFrame(fr, p).slice(0, 2) as [number, number]));
    const nodes: FrameNode[] = [
      ...tubes.map((t, i) => ({ kind: 'tube' as const, index: i, p: add(t.a, scale(t.d, t.h / 2)) })),
      ...plan.contacts.map((c, i) => ({ kind: 'pad' as const, index: i, p: padNode(c, fr, Hp, plan.pad.thickness) })),
    ];
    spec.areas.forEach((a, i) => {
      const p = areaNode(a, fr, Hp, plan.pad.thickness);
      if (p) nodes.push({ kind: 'area', index: i, p });
    });
    spec.bars = autoBars(nodes, plan.bar.radius, fr, Hp).map((b) => ({ pts: b.pts, r: plan.bar.radius }));
  }
  // finishing: bars by hand (over the passive model, as the automatic ones), freeform strokes
  for (const [a, b] of plan.bars) spec.bars.push({ pts: barOver(a, b, plan.bar.radius, fr, Hp), r: plan.bar.radius });
  spec.strokes = plan.strokes.map((st) => ({ mode: st.mode, pts: st.pts, r: st.r }));
  if (plan.type === 'shell') {
    if (plan.margin.length < 3) return null;
    spec.margin = plan.margin.map((p) => toFrame(fr, p).slice(0, 2) as [number, number]);
    // each tube carried down to the shell
    spec.bars.push(...tubeSupports(tubes, fr, Hp));
  }
  if (!tubes.length && !spec.pads.length && !spec.areas.length && !spec.margin) return null;
  return { spec, intrusions };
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
  intrusions: BuildInput['intrusions'];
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
  return JSON.stringify([passive?.key ?? '', plan.type, plan.members, plan.contacts, plan.areas, plan.pad, plan.bar, plan.margin, plan.thickness, plan.strokes, plan.bars, tubes]);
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
  const inp = buildInput(plan, pm);
  if (!inp) {
    built = null;
    buildKey = '';
    if (gv.guide) (gv.guide = null), gv.version++;
    app.changed();
    return;
  }
  const key = JSON.stringify([pm.key, inp.spec]);
  if (key === buildKey) return;
  buildKey = key;
  buildBusy = true;
  setBusy('Building the guide', 0);
  try {
    const r = await runGuideJob<{ pos: Float32Array; idx: Uint32Array; tag: Uint8Array; components: number; volumes: number[] }>(
      { type: 'build', spec: inp.spec, path: pm.path, Hp: pm.Hp },
      (f, stage) => setBusy(`Building the guide: ${stage.toLowerCase()}`, f),
    );
    if (key !== buildKey) return;
    built = { key, ...r, spec: inp.spec, intrusions: inp.intrusions };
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
    return { text: plan.type === 'frame' ? 'Choose the tubes and click contact points on the teeth: the guide is built from them.' : 'Draw the margin (or start from one around the tubes): the shell is built inside it.', error: false };
  }
  const parts: string[] = [];
  let error = false;
  if (built.components === 1) parts.push(`Guide built: one piece, ${Math.round(built.idx.length / 3).toLocaleString('en')} triangles.`);
  else {
    const v = [...built.volumes].map(Math.abs).sort((a, b) => b - a);
    parts.push(`The guide is in ${built.components} separate pieces (${v.map((x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} mm³`).join(', ')}) – add contact points or bars to join them.`);
    error = true;
  }
  for (const t of built.intrusions) {
    parts.push(`The tube of ${t.name} reaches ${t.depth.toFixed(1)} mm into the passive model; the guide is cut there – raise the tube.`);
    error = true;
  }
  return { text: parts.join(' '), error };
}

// ---- contacts and soft-tissue areas in 3D -----------------------------------------------------------

type Mode = 'contacts' | 'area' | 'margin' | 'add' | 'remove' | 'smooth' | 'bar' | null;
let mode: Mode = null;
let areaDraft: Vec3[] | null = null;
let hoverPoint: Vec3 | null = null;

function setMode(m: Mode) {
  if (m !== mode) (areaDraft = null), (barStart = null), (strokeDraft = null);
  mode = m;
  app.changed();
}

/** Finishing: the brush's radius, the stroke being drawn, the first end of a bar by hand. */
let brush = 1.5;
let strokeDraft: GuideStroke | null = null;
let barStart: Vec3 | null = null;
const isBrush = (m: Mode): m is 'add' | 'remove' | 'smooth' => m === 'add' || m === 'remove' || m === 'smooth';

/** Where the ray first meets the built guide (world), or null. */
export function pickGuide(o: Vec3, d: Vec3): Vec3 | null {
  const g = app.guideView.guide;
  if (!g) return null;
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

/** The margin while it is drawn, or one of its points being dragged. */
let marginDrag: { i: number; p: Vec3 } | null = null;

/** A margin around the guide's tubes, on the passive model. */
function autoMargin() {
  const plan = app.guidePlan;
  if (!plan || !passive) return;
  const fr = passive.frame, Hp = passive.Hp;
  const pts = guideMembers(app, plan).map((i) => toFrame(fr, tubeEnds(i)!.bottom).slice(0, 2) as [number, number]);
  if (!pts.length) {
    message = { text: 'The guide has no tubes yet: give implants or pins a guide tube, or draw the margin.', error: true };
    return app.changed();
  }
  const m: Vec3[] = [];
  for (const [u, v] of marginAround(pts, 8, 40)) {
    const H = terrainAt(Hp, u, v);
    if (H !== NONE) m.push(fromFrame(fr, u, v, H));
  }
  if (m.length < 3) return;
  plan.margin = m;
  app.commitHistory();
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

/** Distance from the ray to the segment ab (closest approach). */
function raySegmentDistance(o: Vec3, d: Vec3, a: Vec3, b: Vec3): number {
  const n = 24;
  let best = Infinity;
  for (let k = 0; k <= n; k++) best = Math.min(best, rayPointDistance(o, d, add(a, scale(sub(b, a), k / n))));
  return best;
}

function closeArea() {
  const plan = app.guidePlan;
  if (plan && areaDraft && areaDraft.length >= 3) {
    if (mode === 'margin') plan.margin = areaDraft;
    else plan.areas.push(areaDraft);
    app.commitHistory();
    scheduleBuild();
  }
  areaDraft = null;
  app.changed();
}

function onKey(e: KeyboardEvent) {
  if (panelOpen && mode === 'bar' && barStart && e.key === 'Escape') {
    barStart = null;
    app.changed();
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (!panelOpen || (mode !== 'area' && mode !== 'margin') || !areaDraft) return;
  if (e.key === 'Enter') closeArea();
  else if (e.key === 'Escape') (areaDraft = null), app.changed();
  else if (e.key === 'Backspace') areaDraft.pop(), app.changed();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A click with a tool on: a contact added or removed, a corner of an area. */
function clickAt(o: Vec3, d: Vec3): boolean {
  const plan = app.guidePlan;
  if (!plan || !mode || !panelOpen) return false;
  if (mode === 'bar') {
    const q = pickAny(o, d);
    if (!q) return false;
    if (!barStart) barStart = q;
    else {
      plan.bars.push([barStart, q]);
      barStart = null;
      app.commitHistory();
      scheduleBuild();
    }
    app.changed();
    return true;
  }
  if (isBrush(mode)) return false;
  const p = pickPassive(o, d);
  if (!p) return false;
  if (mode === 'contacts') {
    const i = plan.contacts.findIndex((c) => dist3(c, p) < plan.pad.radius);
    if (i >= 0) plan.contacts.splice(i, 1);
    else plan.contacts.push(p);
    app.commitHistory();
    scheduleBuild();
  } else if (mode === 'margin' && plan.margin.length >= 3 && !areaDraft) {
    // a click on the line puts a point there
    const m = plan.margin;
    let best = -1, bd = 1.2;
    for (let i = 0; i < m.length; i++) {
      const dd = raySegmentDistance(o, d, m[i], m[(i + 1) % m.length]);
      if (dd < bd) (bd = dd), (best = i);
    }
    if (best < 0) return false;
    m.splice(best + 1, 0, p);
    app.commitHistory();
    scheduleBuild();
  } else {
    if (areaDraft && areaDraft.length >= 3 && dist3(areaDraft[0], p) < 1.5) return closeArea(), true;
    (areaDraft ??= []).push(p);
  }
  app.changed();
  return true;
}

function drawDesign(o: CanvasRenderingContext2D, project: (w: Vec3) => [number, number] | null) {
  const plan = app.guidePlan;
  if (!plan) return;
  o.save();
  if (strokeDraft && strokeDraft.pts.length) {
    const q = strokeDraft.pts.map(project).filter((x): x is [number, number] => !!x);
    o.strokeStyle = strokeDraft.mode === 'remove' ? 'rgba(255,120,110,0.7)' : strokeDraft.mode === 'smooth' ? 'rgba(160,200,255,0.7)' : 'rgba(246,238,214,0.75)';
    o.lineCap = o.lineJoin = 'round';
    // as wide on screen as the brush
    const a = project(strokeDraft.pts[0]);
    const b = project(add(strokeDraft.pts[0], scale(app.view3d.screenRight(), strokeDraft.r)));
    o.lineWidth = a && b ? Math.max(3, 2 * Math.hypot(b[0] - a[0], b[1] - a[1])) : 6;
    o.beginPath();
    q.forEach((x, i) => (i ? o.lineTo(x[0], x[1]) : o.moveTo(x[0], x[1])));
    if (q.length === 1) o.lineTo(q[0][0] + 0.1, q[0][1]);
    o.stroke();
  }
  if (barStart) {
    const x = project(barStart);
    if (x) {
      o.beginPath();
      o.arc(x[0], x[1], 6, 0, Math.PI * 2);
      o.fillStyle = 'rgba(246,238,214,0.95)';
      o.fill();
      o.font = '11px system-ui, sans-serif';
      o.fillText('bar from here – click where it ends', x[0] + 9, x[1] - 8);
    }
  }
  // the soft-tissue areas, and the one being drawn
  const poly = (pts: Vec3[], closed: boolean, color: string, dash: number[]) => {
    const q = pts.map(project);
    if (q.some((x) => !x)) return;
    o.setLineDash(dash);
    o.strokeStyle = color;
    o.lineWidth = 2;
    o.beginPath();
    q.forEach((x, i) => (i ? o.lineTo(x![0], x![1]) : o.moveTo(x![0], x![1])));
    if (closed) o.closePath();
    o.stroke();
    o.setLineDash([]);
    o.fillStyle = color;
    for (const x of q) {
      o.beginPath();
      o.arc(x![0], x![1], 3, 0, Math.PI * 2);
      o.fill();
    }
  };
  if (plan.type === 'shell') {
    const m = marginDrag ? plan.margin.map((p, i) => (i === marginDrag!.i ? marginDrag!.p : p)) : plan.margin;
    if (m.length >= 3) poly(m, true, mode === 'margin' ? '#ffd27a' : 'rgba(255,210,122,0.8)', []);
    if (areaDraft?.length) poly(hoverPoint && mode === 'margin' ? [...areaDraft, hoverPoint] : areaDraft, false, '#ffd27a', [5, 4]);
    o.restore();
    return;
  }
  plan.areas.forEach((a, i) => {
    poly(a, true, 'rgba(246,238,214,0.95)', []);
    const c = project(a[0]);
    if (c) {
      o.font = '11px system-ui, sans-serif';
      o.fillStyle = '#f6eed6';
      o.fillText(`Area ${i + 1}`, c[0] + 6, c[1] - 6);
    }
  });
  if (areaDraft?.length) poly(hoverPoint && mode === 'area' ? [...areaDraft, hoverPoint] : areaDraft, false, '#f6eed6', [5, 4]);
  // the contact points
  plan.contacts.forEach((c) => {
    const x = project(c);
    if (!x) return;
    o.beginPath();
    o.arc(x[0], x[1], 5, 0, Math.PI * 2);
    o.fillStyle = 'rgba(246,238,214,0.95)';
    o.fill();
    o.lineWidth = 1.5;
    o.strokeStyle = '#3a3426';
    o.stroke();
  });
  o.restore();
}

// ---- the path of insertion in 3D: an arrow with a handle --------------------------------------------

const ARROW = 18; // mm from the anchor to the handle
let dragPath: Vec3 | null = null;

function tilt(plan: GuidePlan): { tilt: number; occlusal: Vec3 } {
  const occ = occlusalPath(plan);
  const p = plan.path ?? occ;
  return { tilt: (Math.acos(Math.min(1, Math.max(-1, dot(p, occ)))) * 180) / Math.PI, occlusal: occ };
}

const tool: GuideTool = {
  down(o, d) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !gv.anchor || !panelOpen) return false;
    // a point of the margin: dragged
    if (mode === 'margin' && !areaDraft) {
      const i = marginPointAt(o, d);
      if (i >= 0) {
        marginDrag = { i, p: plan.margin[i] };
        return true;
      }
    }
    const handle = add(gv.anchor, scale(plan.path, -ARROW));
    if (rayPointDistance(o, d, handle) <= 2.2) {
      dragPath = plan.path;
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
    return false;
  },
  move(o, d) {
    if (strokeDraft) {
      const p = strokeDraft.mode === 'add' ? pickAny(o, d) : pickGuide(o, d);
      if (p && dist3(p, strokeDraft.pts[strokeDraft.pts.length - 1]) >= Math.max(0.2, strokeDraft.r / 3)) strokeDraft.pts.push(p);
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
    app.requestRender();
  },
  up() {
    const plan = app.guidePlan;
    if (strokeDraft) {
      if (plan) {
        plan.strokes.push(strokeDraft);
        app.commitHistory();
        scheduleBuild();
      }
      strokeDraft = null;
      app.changed();
      return;
    }
    if (marginDrag) {
      if (plan && plan.margin[marginDrag.i] !== marginDrag.p) {
        plan.margin[marginDrag.i] = marginDrag.p;
        app.commitHistory();
        scheduleBuild();
      }
      marginDrag = null;
      app.changed();
      return;
    }
    if (plan && dragPath && dragPath !== plan.path) {
      plan.path = dragPath;
      app.commitHistory();
      void updatePassive();
    }
    dragPath = null;
    app.changed();
  },
  click: (o, d) => clickAt(o, d),
  rightClick(o, d) {
    // a right click on a point of the margin removes it (a margin keeps three)
    const plan = app.guidePlan;
    if (!plan || mode !== 'margin' || areaDraft || plan.margin.length <= 3) return;
    const i = marginPointAt(o, d);
    if (i < 0) return;
    plan.margin.splice(i, 1);
    app.commitHistory();
    scheduleBuild();
    app.changed();
  },
  hover(o, d) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !gv.anchor || !panelOpen) return null;
    if (rayPointDistance(o, d, add(gv.anchor, scale(plan.path, -ARROW))) <= 2.2) return 'grab';
    if (!mode) return null;
    if (isBrush(mode)) return (mode === 'add' ? pickAny(o, d) : pickGuide(o, d)) ? 'crosshair' : null;
    if (mode === 'bar') return pickAny(o, d) ? 'crosshair' : null;
    if (mode === 'margin' && !areaDraft && plan.margin.some((p) => rayPointDistance(o, d, p) < 1.2)) return 'move';
    const p = pickPassive(o, d);
    if ((mode === 'area' || mode === 'margin') && areaDraft?.length) {
      hoverPoint = p;
      app.requestRender();
    }
    return p ? 'crosshair' : null;
  },
  draw(o, project) {
    const plan = app.guidePlan;
    const gv = app.guideView;
    if (!plan?.path || !gv.anchor || !panelOpen) return;
    drawDesign(o, project);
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
    o.fillText(`path of insertion · ${tilt({ ...plan, path }).tilt.toFixed(1)}°`, h[0] + 11, h[1] - 8);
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
    const t = tilt(plan).tilt;
    message = {
      text:
        r.startArea < 0.5
          ? 'Path of insertion suggested: the occlusal direction, which leaves no undercut.'
          : t < 0.05
            ? `Path of insertion suggested: the occlusal direction (${Math.round(r.area)} mm² of undercut; no direction within 25° leaves less).`
            : `Path of insertion suggested: ${t.toFixed(1)}° from the occlusal direction – ${Math.round(r.area)} mm² of undercut instead of ${Math.round(r.startArea)} mm² straight along it.`,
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
  $('btn-guide-export').onclick = () => exportGuide();
  $('btn-guide-calibration').onclick = () => calibration();
  $('btn-guide-start-shell').onclick = () => void start('shell');
  $('btn-guide-delete').onclick = () => {
    app.guidePlan = null;
    clearPassive();
    app.commitHistory();
    app.changed();
  };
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
    app.guideView.showUndercuts = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  $<HTMLInputElement>('guide-show-guide').onchange = (e) => {
    app.guideView.showGuide = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  $<HTMLInputElement>('guide-show-cbct').onchange = (e) => {
    app.guideView.showCbct = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  $<HTMLInputElement>('guide-show-others').onchange = (e) => {
    app.guideView.showOthers = (e.target as HTMLInputElement).checked;
    app.changed();
  };
  // the design: members, contacts, areas, sizes – each change builds the guide again
  const design = (fn: (p: GuidePlan) => void) => {
    const plan = app.guidePlan;
    if (!plan) return;
    fn(plan);
    app.commitHistory();
    scheduleBuild();
    app.changed();
  };
  $('guide-members').onchange = (e) => {
    const box = e.target as HTMLInputElement;
    const id = Number(box.dataset.id);
    design((p) => {
      const now = guideMembers(app, p).map((i) => i.id);
      p.members = box.checked ? [...new Set([...now, id])] : now.filter((x) => x !== id);
    });
  };
  $('btn-guide-contacts').onclick = () => setMode(mode === 'contacts' ? null : 'contacts');
  $('btn-guide-area').onclick = () => setMode(mode === 'area' ? null : 'area');
  $('guide-areas').onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-area]');
    if (b) design((p) => p.areas.splice(Number(b.dataset.area), 1));
  };
  $('guide-rest-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('#btn-guide-clear-contacts')) design((p) => (p.contacts = []));
  };
  const num = (id: string, lo: number, hi: number, set: (p: GuidePlan, v: number) => void) => {
    $<HTMLInputElement>(id).onchange = (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v) && v > 0) design((p) => set(p, Math.max(lo, Math.min(hi, v))));
    };
  };
  $('guide-type-frame').onclick = () => design((p) => (p.type = 'frame'));
  $('guide-type-shell').onclick = () => design((p) => (p.type = 'shell'));
  $('btn-guide-margin').onclick = () => {
    setMode(mode === 'margin' ? null : 'margin');
    if (mode === 'margin' && (app.guidePlan?.margin.length ?? 0) < 3) areaDraft = [];
    app.changed();
  };
  $('btn-guide-margin-auto').onclick = () => autoMargin();
  $('guide-margin-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('#btn-guide-margin-clear')) design((p) => (p.margin = []));
  };
  num('guide-thickness', 1, 5, (p, v) => (p.thickness = v));
  $('guide-finish-box').querySelector('.guide-finish-tools')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-ftool]');
    if (b) setMode(mode === b.dataset.ftool ? null : (b.dataset.ftool as Mode));
  });
  $<HTMLInputElement>('guide-brush').onchange = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (Number.isFinite(v) && v > 0) brush = Math.max(0.5, Math.min(4, v));
  };
  $('guide-bars').onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-bar]');
    if (b) design((p) => p.bars.splice(Number(b.dataset.bar), 1));
  };
  $('guide-finish-info').onclick = (e) => {
    if ((e.target as HTMLElement).closest('#btn-guide-strokes-clear')) design((p) => (p.strokes = []));
  };
  num('guide-pad-d', 2, 10, (p, v) => (p.pad.radius = v / 2));
  num('guide-pad-t', 0.8, 4, (p, v) => (p.pad.thickness = v));
  num('guide-bar-d', 1.5, 5, (p, v) => (p.bar.radius = v / 2));
}

/** Set up once (the module has loaded). */
export function initDesigner(a: App) {
  app = a;
  bindPanel();
  window.addEventListener('keydown', onKey, true);
  app.guideDesigner = { pick: pickPassive, guide: () => built, passive: () => passive };
  app.onGuideRestored = () => {
    if (app.guidePlan) void updatePassive();
    else clearPassive();
  };
  if (app.guidePlan) void updatePassive();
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
    const inp = buildInput(plan, passive);
    if (!inp || JSON.stringify([passive.key, inp.spec]) !== built.key) return null;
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

/** The app's refresh: the panel's fields, its tools in 3D while it is open. */
export function refreshDesigner(open: boolean) {
  panelOpen = open;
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
  if (!plan) return;
  const sel = $<HTMLSelectElement>('guide-base');
  const html = baseChoices(app)
    .map((c) => `<option value="${c.kind}:${c.id}">${c.name.replace(/[<>&]/g, '')}</option>`)
    .join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  if (plan.base) sel.value = `${plan.base.kind}:${plan.base.id}`;
  const off = $<HTMLInputElement>('guide-offset');
  if (document.activeElement !== off) off.value = String(plan.offset);
  $<HTMLSelectElement>('guide-h').value = String(plan.h);
  $('guide-path-info').textContent = plan.path ? `– ${tilt(plan).tilt.toFixed(1)}° from the occlusal direction` : '';
  $('guide-undercut-area').textContent = passive ? (passive.undercutArea >= 0.5 ? `${Math.round(passive.undercutArea)} mm² of undercut blocked out along the path.` : 'No undercut along the path.') : '';
  $<HTMLInputElement>('guide-show-passive').checked = app.guideView.showPassive;
  $<HTMLInputElement>('guide-show-undercuts').checked = app.guideView.showUndercuts;
  const st = $('guide-status');
  st.textContent = message?.text ?? (passive ? 'Passive model ready.' : '');
  st.classList.toggle('error-text', !!message?.error);
  showProgress();
  refreshDesign(plan);
  // the tubes moved, or something else the guide is made of changed (undo, a project): built again
  if (passive && inputsKeyOf(plan) !== inputsKey) scheduleBuild();
}

const esc = (t: string) => t.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
function setHtml(id: string, html: string) {
  const el = $(id);
  if (el.innerHTML !== html) el.innerHTML = html;
}

/** The design part of the panel (the frame guide's members, contacts, areas and sizes). */
function refreshDesign(plan: GuidePlan) {
  const frame = plan.type === 'frame';
  $('guide-frame-box').classList.toggle('hidden', !frame);
  $('guide-shell-box').classList.toggle('hidden', plan.type !== 'shell');
  $('guide-type-frame').classList.toggle('active', frame);
  $('guide-type-shell').classList.toggle('active', plan.type === 'shell');
  // (a tool of the other type is put away)
  if ((frame && mode === 'margin') || (!frame && (mode === 'contacts' || mode === 'area'))) (mode = null), (areaDraft = null);
  $('btn-guide-margin').classList.toggle('active', mode === 'margin');
  $('btn-guide-margin').textContent = plan.margin.length >= 3 ? 'Edit margin' : 'Draw margin';
  const mh = $('guide-margin-hint');
  mh.textContent =
    mode !== 'margin'
      ? ''
      : areaDraft
        ? 'Click round the teeth and gum in 3D; click the first point again or press Enter to close the margin, Backspace takes the last point back, Esc cancels.'
        : 'Drag a point to move it, click the line to add a point, right-click a point to remove it.';
  mh.classList.toggle('hidden', mode !== 'margin');
  setHtml('guide-margin-info', plan.margin.length >= 3 ? `Margin: ${plan.margin.length} points <button id="btn-guide-margin-clear" class="link-btn" title="Remove the margin (Ctrl+Z brings it back)">Remove</button>` : 'No margin yet.');
  const th = $<HTMLInputElement>('guide-thickness');
  if (document.activeElement !== th) th.value = String(plan.thickness);
  if (!panelOpen && mode) mode = null, (areaDraft = null);
  const members = new Set(guideMembers(app, plan).map((i) => i.id));
  const withTube = app.implants.filter((i) => i.tube);
  setHtml(
    'guide-members',
    withTube.length
      ? withTube
          .map((i) => `<label class="check small"><input type="checkbox" data-id="${i.id}"${members.has(i.id) ? ' checked' : ''} /> <span class="swatch" style="background:${i.pin ? '#b48cff' : '#ff925c'}"></span>${esc(i.pin ? i.name : `Implant ${i.name}`)} <span class="muted">– tube Ø${i.tube!.inner}/${i.tube!.outer}</span></label>`)
          .join('')
      : '<span class="muted small">No guide tubes yet: give implants or pins a tube (Implants panel → Guide tube).</span>',
  );
  $('btn-guide-contacts').classList.toggle('active', mode === 'contacts');
  $('btn-guide-area').classList.toggle('active', mode === 'area');
  const hint = $('guide-tool-hint');
  hint.textContent =
    mode === 'contacts'
      ? 'Click the teeth in 3D where the guide rests; click a pad again to remove it. Dragging still turns the view.'
      : mode === 'area'
        ? 'Click around the area in 3D; click the first point again or press Enter to close it, Backspace takes the last point back, Esc cancels.'
        : '';
  hint.classList.toggle('hidden', !mode);
  const n = plan.contacts.length;
  setHtml('guide-rest-info', n ? `${n} contact point${n === 1 ? '' : 's'} <button id="btn-guide-clear-contacts" class="link-btn" title="Remove all contact points (Ctrl+Z brings them back)">Remove all</button>` : 'No contact points yet.');
  setHtml('guide-areas', plan.areas.map((a, i) => `<li><span>Soft-tissue area ${i + 1} <span class="muted">· ${a.length} points</span></span><button data-area="${i}" title="Remove this area">✕</button></li>`).join(''));
  const field = (id: string, v: number) => {
    const el = $<HTMLInputElement>(id);
    if (document.activeElement !== el) el.value = String(+v.toFixed(2));
  };
  field('guide-pad-d', plan.pad.radius * 2);
  field('guide-pad-t', plan.pad.thickness);
  field('guide-bar-d', plan.bar.radius * 2);
  for (const b of $('guide-finish-box').querySelectorAll<HTMLButtonElement>('button[data-ftool]')) b.classList.toggle('active', mode === b.dataset.ftool);
  const fh = $('guide-finish-hint');
  fh.textContent = isBrush(mode)
    ? `Drag over the guide in 3D to ${mode === 'add' ? 'add material (also on the model where there is no guide yet)' : mode === 'remove' ? 'take material away – tubes, bores and the drill’s way in stay' : 'smooth it'}. A drag that starts off the guide turns the view.`
    : mode === 'bar'
      ? barStart
        ? 'Click where the bar ends (Esc cancels).'
        : 'Click where a bar starts, then where it ends: it runs over the passive model.'
      : '';
  fh.classList.toggle('hidden', !fh.textContent);
  const ns = plan.strokes.length;
  setHtml('guide-finish-info', ns ? `${ns} freeform edit${ns === 1 ? '' : 's'} (Ctrl+Z takes the last back) <button id="btn-guide-strokes-clear" class="link-btn" title="Remove every freeform edit">Remove all</button>` : 'No freeform edits.');
  setHtml('guide-bars', plan.bars.map((b, i) => `<li><span>Bar by hand ${i + 1} <span class="muted">· ${dist3(b[0], b[1]).toFixed(1)} mm</span></span><button data-bar="${i}" title="Remove this bar">✕</button></li>`).join(''));
  $<HTMLInputElement>('guide-show-guide').checked = app.guideView.showGuide;
  $<HTMLInputElement>('guide-show-cbct').checked = app.cbct3dShown();
  $<HTMLInputElement>('guide-show-others').checked = app.guideView.showOthers;
  const gs = guideState();
  const bs = $('guide-build-status');
  bs.textContent = gs?.text ?? '';
  bs.classList.toggle('error-text', !!gs?.error);
}
