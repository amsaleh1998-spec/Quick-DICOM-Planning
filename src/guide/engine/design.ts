// From the guide's design (what the person chose: tubes, contact surfaces, a margin, windows, bars)
// to what the field builder takes (field.ts). Everything across the path is worked out here, in
// the path frame: the teeth on the model, the contact surfaces a click on a tooth gives, the arch
// and the connectors along it, the windows, the bars that bridge a housing to a shell.

import type { Vec3 } from '../../math';
import { Arch, archFromTerrain, archProject, makeArch } from './arch';
import { Connector, FrameNode, alongArch, drape, drawnBar, orderAlongArch } from './connectors';
import { BarSpec, BoreSpec, CylSpec, GuideSpec, StrokeSpec } from './field';
import { Grid2, gridAt, maskDistance, paintStroke, polygonDistance } from './sdf2d';
import type { MarginPoint } from './margin';
import { TeethMap, ToothInfo, segmentTeeth, toothAt, toothTop, windowMask } from './teeth';
import { NONE, PathFrame, Terrain, terrainAt, toFrame } from './terrain';

/** A tube (an implant's or a pin's) in the guide, world mm. */
export interface HousingInput {
  /** the tube's bottom centre, its axis (towards its top, away from the jaw), height, outer and inner radius */
  a: Vec3;
  d: Vec3;
  h: number;
  r: number;
  inner: number;
  /** its seat's key (export offsets) */
  key?: string;
}

export interface DesignInput {
  kind: 'frame' | 'shell';
  h: number;
  fr: PathFrame;
  Hp: Terrain;
  /** the arch across the path (u, v), from the panoramic curve; null: from the model */
  arch: [number, number][] | null;
  housings: HousingInput[];
  /** the housing's wall round each tube */
  wall: number;
  /** frame guide: teeth clicked (a contact surface each, down to `depth` below the cusps), painted contact */
  teeth: { u: number; v: number; depth: number }[];
  paint: { pts: [number, number][]; r: number; erase: boolean }[];
  contactThickness: number;
  bar: { width: number; height: number };
  /** bars the person routes (a cross-arch bar): (u, v) points clicked */
  crossBars: [number, number][][];
  /** shell guide: its margin – points (u, v) with their height on the model (w) – and thickness */
  margin: MarginPoint[];
  thickness: number;
  /** inspection windows: teeth clicked (u, v) */
  windows: [number, number][];
  strokes: StrokeSpec[];
}

export interface DesignInfo {
  arch: Arch | null;
  teeth: TeethMap;
  /** what the frame's connectors join, in order along the arch */
  nodes: FrameNode[];
  connectors: (Connector & { holds: boolean })[];
  /** contact surface and window masks (over Hp's nodes) */
  contact: Uint8Array | null;
  windows: Uint8Array | null;
  /** clicks that found no tooth (index into teeth / windows) */
  missedTeeth: number[];
  missedWindows: number[];
  /** housings joined to the rest on one side only (a frame's end), and not at all */
  oneSided: number[];
  loose: number[];
}

const teethCache = new WeakMap<Terrain, TeethMap>();
/** The teeth on a passive model (worked out once per model). */
export function teethOf(Hp: Terrain): TeethMap {
  let m = teethCache.get(Hp);
  if (!m) teethCache.set(Hp, (m = segmentTeeth(Hp)));
  return m;
}

const archCache = new WeakMap<Terrain, Arch | null>();
/** The arch: from the panoramic curve given, else from the model. */
export function archOf(Hp: Terrain, pts: [number, number][] | null): Arch | null {
  if (pts && pts.length >= 2) return makeArch(pts);
  if (!archCache.has(Hp)) archCache.set(Hp, archFromTerrain(Hp));
  return archCache.get(Hp)!;
}

/** The (u, v) a tube's housing stands on: its axis where the tube starts. */
export const housingUV = (fr: PathFrame, t: HousingInput): [number, number] => {
  const q = toFrame(fr, t.a);
  return [q[0], q[1]];
};

/** The contact surface of a tooth clicked: its top down to `depth` (null: no tooth there). */
export function toothContact(Hp: Terrain, u: number, v: number, depth: number): { tooth: ToothInfo; mask: Uint8Array } | null {
  const m = teethOf(Hp);
  const t = toothAt(Hp, m, u, v);
  if (!t) return null;
  return { tooth: t, mask: toothTop(Hp, m, t, depth) };
}

/**
 * Contact surfaces to suggest: the teeth next to each housing along the arch, on both sides (within
 * 16 mm), so every housing is held from both sides. (u, v) of each tooth's top.
 */
export function suggestContacts(Hp: Terrain, arch: Arch | null, sites: [number, number][]): [number, number][] {
  const m = teethOf(Hp);
  if (!arch || !sites.length) return [];
  const teeth = m.teeth.map((t) => ({ t, s: archProject(arch, t.u, t.v).s }));
  const out = new Set<ToothInfo>();
  for (const [u, v] of sites) {
    const s = archProject(arch, u, v).s;
    let lo: (typeof teeth)[0] | null = null, hi: (typeof teeth)[0] | null = null;
    for (const x of teeth) {
      if (x.s < s - 1 && s - x.s < 16 && (!lo || x.s > lo.s)) lo = x;
      if (x.s > s + 1 && x.s - s < 16 && (!hi || x.s < hi.s)) hi = x;
    }
    if (lo) out.add(lo.t);
    if (hi) out.add(hi.t);
  }
  return [...out].map((t) => [t.u, t.v]);
}

/** The guide's spec from its design, and what was worked out on the way. */
export function designGuide(inp: DesignInput): { spec: GuideSpec; info: DesignInfo } {
  const { fr, Hp } = inp;
  const teeth = teethOf(Hp);
  const arch = archOf(Hp, inp.arch);
  const g2: Grid2 = { u0: Hp.u0, v0: Hp.v0, h: Hp.h, nu: Hp.nu, nv: Hp.nv };
  const N = Hp.nu * Hp.nv;
  const tubes: CylSpec[] = [], bores: BoreSpec[] = [], access: BoreSpec[] = [];
  for (const t of inp.housings) {
    const top: Vec3 = [t.a[0] + t.d[0] * t.h, t.a[1] + t.d[1] * t.h, t.a[2] + t.d[2] * t.h];
    tubes.push({ a: t.a, d: t.d, h: t.h, r: t.r, wall: inp.wall });
    bores.push({ a: t.a, d: t.d, r: t.inner, key: t.key });
    access.push({ a: top, d: t.d, r: t.r });
  }
  const info: DesignInfo = { arch, teeth, nodes: [], connectors: [], contact: null, windows: null, missedTeeth: [], missedWindows: [], oneSided: [], loose: [] };
  const bars: BarSpec[] = [];
  const { width, height } = inp.bar;
  let contact: Uint8Array | null = null;
  let contactLevel: Float32Array | null = null;
  let margin: MarginPoint[] | null = null;
  // inspection windows
  let windows: Uint8Array | null = null;
  inp.windows.forEach(([u, v], n) => {
    const t = toothAt(Hp, teeth, u, v);
    if (!t) return info.missedWindows.push(n);
    const w = windowMask(Hp, teeth, t);
    windows ??= new Uint8Array(N);
    for (let o = 0; o < N; o++) if (w[o]) windows[o] = 1;
  });
  // (how far each node is from a window: a bar ends short of one, so it does not cover it)
  const winDist = windows ? maskDistance(windows, g2) : null;
  if (inp.kind === 'frame') {
    // contact surfaces: the teeth clicked, then what was painted (and rubbed out)
    const nodes: Omit<FrameNode, 's' | 'd'>[] = [];
    const mask = new Uint8Array(N);
    const level = new Float32Array(N).fill(NONE);
    let any = false;
    inp.teeth.forEach((c, n) => {
      const r = toothContact(Hp, c.u, c.v, c.depth);
      if (!r) return info.missedTeeth.push(n);
      let su = 0, sv = 0, cnt = 0;
      const lv = r.tooth.top - c.depth;
      for (let o = 0; o < N; o++)
        if (r.mask[o]) {
          mask[o] = 1;
          level[o] = Math.max(level[o], lv);
          su += Hp.u0 + (o % Hp.nu) * Hp.h;
          sv += Hp.v0 + Math.floor(o / Hp.nu) * Hp.h;
          cnt++;
        }
      any = true;
      nodes.push({ kind: 'contact', index: n, u: su / cnt, v: sv / cnt });
    });
    inp.paint.forEach((p, n) => {
      paintStroke(mask, g2, p.pts, p.r, p.erase ? 0 : 1);
      // (painted: no floor – a painted surface goes where it is painted)
      if (!p.erase) {
        const m = new Uint8Array(N);
        paintStroke(m, g2, p.pts, p.r, 1);
        for (let o = 0; o < N; o++) if (m[o]) level[o] = NONE;
      }
      if (p.erase || !p.pts.length) return;
      any = true;
      const q = p.pts[Math.floor(p.pts.length / 2)];
      nodes.push({ kind: 'contact', index: inp.teeth.length + n, u: q[0], v: q[1] });
    });
    for (let o = 0; o < N; o++) if (Hp.H[o] === NONE) mask[o] = 0;
    if (any) (contact = mask), (contactLevel = level);
    inp.housings.forEach((t, n) => {
      const [u, v] = housingUV(fr, t);
      nodes.push({ kind: 'housing', index: n, u, v });
    });
    // connectors: each part joined to the next along the arch (a chain: a housing between two
    // others is held from both sides); without an arch, in a straight line
    const ordered = arch ? orderAlongArch(arch, nodes) : nodes.map((x) => ({ ...x, s: 0, d: 0 }));
    // (a contact surface painted away entirely holds nothing)
    const live = ordered.filter((x) => x.kind === 'housing' || nodeCovered(x, mask, Hp));
    info.nodes = live;
    for (let i = 0; i + 1 < live.length; i++) {
      const a = live[i], b = live[i + 1];
      const path = arch ? alongArch(arch, a, b) : [[a.u, a.v] as [number, number], [b.u, b.v] as [number, number]];
      // (ending on a contact surface with a window in it: short of the window, on the rim left round it)
      if (winDist) {
        const clear = (p: [number, number]) => gridAt(winDist, g2, p[0], p[1]) >= width / 2 + 0.6;
        if (b.kind === 'contact') while (path.length > 2 && !clear(path[path.length - 1])) path.pop();
        if (a.kind === 'contact') while (path.length > 2 && !clear(path[0])) path.shift();
      }
      const pts = drape(path, Hp, width, height);
      if (pts.length < 2) continue;
      const holds = a.kind === 'housing' || b.kind === 'housing';
      info.connectors.push({ from: i, to: i + 1, pts, holds });
      bars.push({ pts, width, height, holds });
    }
    live.forEach((x, i) => {
      if (x.kind !== 'housing') return;
      const n = (i > 0 ? 1 : 0) + (i + 1 < live.length ? 1 : 0);
      if (n === 0) info.loose.push(x.index);
      else if (n === 1) info.oneSided.push(x.index);
    });
  } else if (inp.margin.length >= 3) {
    margin = inp.margin;
    // a housing outside the shell: bridged to it by a bar to the nearest point well inside it
    inp.housings.forEach((t, n) => {
      const [u, v] = housingUV(fr, t);
      const R = t.r + inp.wall;
      if (polygonDistance(margin!, u, v) < -R) return;
      let best: [number, number] | null = null, bd = Infinity;
      for (let r = 1; r < 25 && !best; r += 0.5)
        for (let k = 0; k < 48; k++) {
          const a = (2 * Math.PI * k) / 48;
          const p: [number, number] = [u + r * Math.cos(a), v + r * Math.sin(a)];
          if (polygonDistance(margin!, p[0], p[1]) < -2 && terrainAt(Hp, p[0], p[1]) !== NONE && r < bd) (bd = r), (best = p);
        }
      if (!best) return info.loose.push(n);
      const n2 = Math.max(2, Math.ceil(bd / 0.5) + 1);
      const path: [number, number][] = [];
      for (let k = 0; k < n2; k++) path.push([u + ((best[0] - u) * k) / (n2 - 1), v + ((best[1] - v) * k) / (n2 - 1)]);
      const pts = drape(path, Hp, width, height);
      if (pts.length >= 2) {
        info.connectors.push({ from: -1, to: -1, pts, holds: true });
        bars.push({ pts, width, height, holds: true });
      }
    });
  }
  // bars the person routed (on either type)
  for (const cb of inp.crossBars) {
    if (cb.length < 2) continue;
    const c = drawnBar(cb, Hp, width, height);
    if (c.pts.length < 2) continue;
    info.connectors.push({ ...c, holds: true });
    bars.push({ pts: c.pts, width, height, holds: true });
  }
  info.contact = contact;
  info.windows = windows;
  const spec: GuideSpec = {
    kind: inp.kind,
    h: inp.h,
    contact,
    contactThickness: inp.contactThickness,
    contactLevel,
    margin,
    thickness: inp.thickness,
    bars,
    windows,
    tubes,
    bores,
    access,
    strokes: inp.strokes,
  };
  return { spec, info };
}

/** A contact node still has its surface under it (within 1.5 mm). */
function nodeCovered(x: { u: number; v: number }, mask: Uint8Array, Hp: Terrain): boolean {
  const R = Math.ceil(1.5 / Hp.h);
  const i0 = Math.round((x.u - Hp.u0) / Hp.h), j0 = Math.round((x.v - Hp.v0) / Hp.h);
  for (let dj = -R; dj <= R; dj++)
    for (let di = -R; di <= R; di++) {
      const i = i0 + di, j = j0 + dj;
      if (i >= 0 && j >= 0 && i < Hp.nu && j < Hp.nv && mask[i + j * Hp.nu]) return true;
    }
  return false;
}
