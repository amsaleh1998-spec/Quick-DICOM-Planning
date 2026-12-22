// The ideal position of waxup teeth, from the reading of the jaw scans (archScan.ts):
//   along the arch   in contact with the teeth on both sides (scanned or already set up), sized to
//                    the space; at a free end as wide as the same tooth on the other side
//   across the arch  on the line through the crowns, turned with it
//   height           level with the neighbours, as the library's cusps stand to each other
//   antagonist       then closed onto the opposing jaw: moved up / down, tilted and shifted a little
//                    so the occlusal surface meets it in as many places as possible, touching it
//                    without reaching into it. Front teeth keep their height and step forward
//                    (upper) or back (lower) instead.

import { Vec3, add, clamp, cross, dot, normalize, scale, sub } from '../math';
import { Affine, applyV, axisAngle, compose, fromRot } from '../affine';
import { ArchReading, JawReading, LibShape, OccFrame, fieldOf, libArchOf, upOf } from './archScan';
import { HeightField } from './occlusion';
import { Jaw, ToothLibrary, contralateral, jawOf, jawOrder } from './library';
import { libAxes } from './chain';

/** A tooth that is already set up (world): a neighbour the new ones take into account. */
export interface PlacedTooth {
  fdi: number;
  T: Affine;
  pos: Float32Array;
  idx: Uint32Array;
}

export interface IdealTooth {
  fdi: number;
  /** library -> world */
  T: Affine;
  /** what it stands between: teeth on both sides, on one side, on its own place, or none */
  site: 'between' | 'end' | 'tooth' | 'arch';
  /** whether it touches the opposing jaw; null: nothing opposite to go by */
  contact: boolean | null;
  /** its width compared with its usual one (below 1: a tight space) */
  width: number;
}

export interface IdealInput {
  lib: ToothLibrary;
  reading: ArchReading;
  /** waxup teeth that stay: neighbours, and antagonists when they are of the other jaw */
  placed: PlacedTooth[];
  /** vertices of teeth that have been shaped (library coordinates) */
  shapes?: Map<number, Float32Array>;
}

/** A tooth beside the space: where it stands on the arch. */
interface Anchor {
  fdi: number;
  s0: number;
  s1: number;
  top: number;
  mid: number;
  /** size compared with the library's crown (along, across) */
  rm: number;
  rb: number;
}

/** From the occlusal frame into the world. */
export const frameAffine = (fr: OccFrame): Affine => {
  const [x, y, z] = fr.F;
  return [x[0], y[0], z[0], fr.O[0], x[1], y[1], z[1], fr.O[1], x[2], y[2], z[2], fr.O[2]];
};

const toOcc = (fr: OccFrame, p: Vec3): Vec3 => {
  const d = sub(p, fr.O);
  return [dot(d, fr.F[0]), dot(d, fr.F[1]), dot(d, fr.F[2])];
};

/** Where a set-up tooth stands on the arch. */
function anchorOf(t: PlacedTooth, r: JawReading, fr: OccFrame, sh: LibShape): Anchor {
  const up = upOf(r.jaw);
  let s0 = Infinity, s1 = -Infinity, top = -Infinity, b0 = Infinity, b1 = -Infinity;
  const c = toOcc(fr, applyV(t.T, sh.tpl.centroid));
  const sc = r.curve.nearest(c[0], c[1]).s;
  const cp = r.curve.at(sc);
  for (let i = 0; i < t.pos.length; i += 3) {
    const q = toOcc(fr, applyV(t.T, [t.pos[i], t.pos[i + 1], t.pos[i + 2]]));
    const m = (q[0] - cp.p[0]) * cp.t[0] + (q[1] - cp.p[1]) * cp.t[1];
    const b = (q[0] - cp.p[0]) * cp.n[0] + (q[1] - cp.p[1]) * cp.n[1];
    const u = up * q[2] - r.level(q[0], q[1]);
    s0 = Math.min(s0, sc + m);
    s1 = Math.max(s1, sc + m);
    top = Math.max(top, u);
    if (u > -4) {
      b0 = Math.min(b0, b);
      b1 = Math.max(b1, b);
    }
  }
  const across = b1 > b0;
  return { fdi: t.fdi, s0, s1, top, mid: across ? (b0 + b1) / 2 : 0, rm: (s1 - s0) / sh.md, rb: across ? (b1 - b0) / sh.bl : 1 };
}

interface Slot {
  fdi: number;
  s0: number;
  s1: number;
  site: IdealTooth['site'];
}

const mean = (v: number[], d: number) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : d);
/** How much a tooth is made narrower / wider to fill its space. */
const RANGE: [number, number] = [0.72, 1.15];

/** The room every wanted tooth gets along the arch. */
function slotsOf(fdis: ReadonlySet<number>, r: JawReading, shape: Map<number, LibShape>, anchors: Map<number, Anchor>, onTooth: Map<number, Anchor>): Slot[] {
  const order = jawOrder(r.jaw).filter((f) => shape.has(f));
  const size = clamp(mean([...anchors.values(), ...onTooth.values()].map((a) => a.rm), 1), 0.88, 1.12);
  const out: Slot[] = [];
  /** as wide as the same tooth on the other side, or the library's in this patient's size */
  const wide = (fdi: number) => {
    const o = anchors.get(contralateral(fdi)) ?? onTooth.get(contralateral(fdi));
    return shape.get(fdi)!.md * (o ? clamp(o.rm, 0.8, 1.2) : size);
  };
  for (let i = 0; i < order.length; ) {
    if (anchors.has(order[i])) {
      i++;
      continue;
    }
    const own = onTooth.get(order[i]);
    if (own) {
      out.push({ fdi: order[i], s0: own.s0, s1: own.s1, site: 'tooth' });
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < order.length && !anchors.has(order[j + 1]) && !onTooth.has(order[j + 1])) j++;
    const edge = (k: number) => anchors.get(order[k]) ?? onTooth.get(order[k]);
    const L = i > 0 ? edge(i - 1) : undefined, R = j + 1 < order.length ? edge(j + 1) : undefined;
    let run = order.slice(i, j + 1);
    i = j + 1;
    if (!run.some((f) => fdis.has(f))) continue;
    if (L && R) {
      const room = R.s0 - L.s1;
      const need = (t: number[]) => t.reduce((a, f) => a + wide(f), 0);
      // a space that has closed partly: only the teeth asked for go into it
      if (room / need(run) < 0.8) run = run.filter((f) => fdis.has(f));
      const f = clamp(room / need(run), ...RANGE);
      // room to spare: beside the neighbour the teeth asked for stand next to, or in the middle
      const spare = room - need(run) * f;
      const a = fdis.has(run[0]), z = fdis.has(run[run.length - 1]);
      let s = L.s1 + (a === z ? spare / 2 : a ? 0 : spare);
      for (const t of run) {
        const w = wide(t) * f;
        if (fdis.has(t)) out.push({ fdi: t, s0: s, s1: s + w, site: 'between' });
        s += w;
      }
    } else if (L) {
      let s = L.s1;
      for (const t of run) {
        const w = wide(t);
        if (fdis.has(t)) out.push({ fdi: t, s0: s, s1: s + w, site: 'end' });
        s += w;
      }
    } else if (R) {
      let s = R.s0;
      for (const t of [...run].reverse()) {
        const w = wide(t);
        if (fdis.has(t)) out.push({ fdi: t, s0: s - w, s1: s, site: 'end' });
        s -= w;
      }
    } else {
      // no teeth at all: side by side outwards from the midline
      const right = run.filter((f) => [1, 4].includes(Math.floor(f / 10))).reverse(), left = run.filter((f) => ![1, 4].includes(Math.floor(f / 10)));
      const c = r.curve.nearest(...midPoint(r)).s;
      for (const [list, sg] of [[right, -1], [left, 1]] as const) {
        let s = c;
        for (const t of list) {
          const w = wide(t);
          if (fdis.has(t)) out.push({ fdi: t, s0: Math.min(s, s + sg * w), s1: Math.max(s, s + sg * w), site: 'arch' });
          s += sg * w;
        }
      }
    }
  }
  return out;
}

/** Where the midline meets the arch curve. */
function midPoint(r: JawReading): [number, number] {
  const a = r.at.get(r.jaw === 'upper' ? 11 : 41)!, b = r.at.get(r.jaw === 'upper' ? 21 : 31)!;
  return r.curve.position((a + b) / 2);
}

/** Neighbours' value at an arch position: the nearest ones on both sides (and the other side's tooth) count most. */
function near(fdi: number, s: number, list: { a: Anchor; v: number }[], fallback: number): number {
  let w = 0, v = 0;
  for (const { a, v: x } of list) {
    const d = Math.abs((a.s0 + a.s1) / 2 - s);
    let g = 1 / (1 + (d / 5) ** 4);
    if (a.fdi === contralateral(fdi)) g += 0.25;
    w += g;
    v += g * x;
  }
  // (far from any tooth: towards the usual)
  return (v + 0.02 * fallback) / (w + 0.02);
}

/** Changes of a tooth's pose: a tooth: shift across the arch, height, tilt (about the arch), tip (about the cheek axis), turn. */
type Pose = [b: number, h: number, tilt: number, tip: number, turn: number];

/** Set the wanted teeth of the reading's jaws up in their ideal positions. */
export function idealTeeth(fdis: Iterable<number>, o: IdealInput): IdealTooth[] {
  const out: IdealTooth[] = [];
  const all = new Set(fdis);
  const placed = o.placed.filter((t) => !all.has(t.fdi));
  // the jaw with more of its own teeth first: it is the antagonist the other one closes onto
  const count = (j: Jaw) => o.reading.jaws[j].teeth.length + placed.filter((t) => jawOf(t.fdi) === j).length;
  const jaws = (['lower', 'upper'] as Jaw[]).sort((a, b) => count(b) - count(a));
  for (const jaw of jaws) {
    const mine = new Set([...all].filter((f) => jawOf(f) === jaw));
    if (!mine.size) continue;
    const done = out.map((t) => ({ fdi: t.fdi, T: t.T, pos: o.lib.teeth.get(t.fdi)!.pos, idx: o.lib.teeth.get(t.fdi)!.idx }));
    out.push(...idealJaw(jaw, mine, o, [...placed, ...done]));
  }
  return out;
}

function idealJaw(jaw: Jaw, fdis: ReadonlySet<number>, o: IdealInput, placed: PlacedTooth[]): IdealTooth[] {
  const { lib, reading } = o;
  const fr = reading.frame;
  const r = reading.jaws[jaw];
  const { shape } = libArchOf(lib, jaw);
  const up = upOf(jaw);
  const anchors = new Map<number, Anchor>(), onTooth = new Map<number, Anchor>();
  for (const t of r.teeth) {
    const sh = shape.get(t.fdi)!;
    const a: Anchor = { fdi: t.fdi, s0: t.s0, s1: t.s1, top: t.top, mid: t.mid, rm: (t.s1 - t.s0) / sh.md, rb: t.width / sh.bl };
    (fdis.has(t.fdi) ? onTooth : anchors).set(t.fdi, a);
  }
  // (a waxup tooth on a scanned one replaces it)
  for (const t of placed) if (jawOf(t.fdi) === jaw && shape.has(t.fdi)) anchors.set(t.fdi, anchorOf(t, r, fr, shape.get(t.fdi)!));
  const slots = slotsOf(fdis, r, shape, anchors, onTooth);

  // the opposing jaw: its scan and its waxup teeth
  const other: Jaw = jaw === 'upper' ? 'lower' : 'upper';
  const opp = placed.filter((t) => jawOf(t.fdi) === other);
  let hf: HeightField | null = reading.jaws[other].field;
  if (opp.length) {
    const teeth = opp.map((t) => ({ pos: transformed(t), idx: t.idx }));
    if (hf) {
      hf = hf.clone();
      for (const t of teeth) hf.add(t.pos, t.idx);
    } else hf = fieldOf(teeth, fr, other, 0.2);
  }

  const known = [...anchors.values(), ...onTooth.values()];
  const tops = known.map((a) => ({ a, v: a.top - shape.get(a.fdi)!.top }));
  const wides = known.map((a) => ({ a, v: a.rb }));
  const W = frameAffine(fr);
  const found = slots.map((sl) => {
    const sh = shape.get(sl.fdi)!;
    const own = onTooth.get(sl.fdi);
    const s = (sl.s0 + sl.s1) / 2;
    const km = (sl.s1 - sl.s0) / sh.md;
    const kb = clamp(own ? own.rb : 0.5 * near(sl.fdi, s, wides, 1) + 0.5 * km, 0.8, 1.25);
    const kh = clamp((km + kb) / 2, 0.85, 1.15);
    const top = own ? own.top : sh.top * kh + near(sl.fdi, s, tops, 0);
    // its axes: along the chord of its room, upright on the jaw's plate
    const P0 = r.curve.position(sl.s0), P1 = r.curve.position(sl.s1), P = r.curve.position(s);
    const [a, b] = P;
    const g: Vec3 = [-up * (r.level(a + 1, b) - r.level(a, b)), -up * (r.level(a, b + 1) - r.level(a, b)), 1];
    const z = normalize(g);
    let md: Vec3 = [P1[0] - P0[0], P1[1] - P0[1], 0];
    md = normalize(sub(md, scale(z, dot(md, z))));
    const bl = cross(md, z); // (x left × z up: buccal, as on the library arch)
    const oc = scale(z, up);
    const la = libAxes(lib, sh.tpl);
    const c = sh.tpl.centroid;
    // library axes -> tooth axes, each with its size
    const A = (rr: number, cc: number) => md[rr] * la.md[cc] * km + bl[rr] * la.bl[cc] * kb + oc[rr] * la.oc[cc] * kh;
    const R = [A(0, 0), A(0, 1), A(0, 2), A(1, 0), A(1, 1), A(1, 2), A(2, 0), A(2, 1), A(2, 2)];
    // the crown's middle on the arch line, its highest point at the height wanted
    const mid = own ? own.mid : 0;
    const on: Vec3 = [a, b, up * (r.level(a, b) + top)];
    const centre = add(on, add(add(scale(md, -sh.mdMid * km), scale(bl, mid - sh.mid * kb)), scale(oc, -(sh.top - up * c[2]) * kh)));
    const t: Vec3 = [
      centre[0] - (R[0] * c[0] + R[1] * c[1] + R[2] * c[2]),
      centre[1] - (R[3] * c[0] + R[4] * c[1] + R[5] * c[2]),
      centre[2] - (R[6] * c[0] + R[7] * c[1] + R[8] * c[2]),
    ];
    const T0 = fromRot(R, t);
    const c1 = hf ? close(T0, sh, o.shapes?.get(sl.fdi) ?? sh.tpl.pos, sl.fdi, up, hf, { md, bl, oc, centre }, REACH[sl.site]) : { T: T0, h: 0, contact: null, room: Infinity };
    return { ...c1, fdi: sl.fdi, site: sl.site, oc, width: km };
  });
  // teeth with nothing to touch go up or down with those beside them that do
  const order = jawOrder(jaw);
  return found.map((t): IdealTooth => {
    let T = t.T;
    if (!t.contact && (t.site === 'end' || t.site === 'arch')) {
      const by = found.filter((x) => x.contact && x.fdi % 10 > 3 && Math.abs(order.indexOf(x.fdi) - order.indexOf(t.fdi)) <= 2);
      const d = Math.min(mean(by.map((x) => x.h), t.h) - t.h, t.room);
      T = compose([1, 0, 0, t.oc[0] * d, 0, 1, 0, t.oc[1] * d, 0, 0, 1, t.oc[2] * d], T);
    }
    return { fdi: t.fdi, T: compose(W, T), site: t.site, contact: t.contact, width: t.width };
  });
}

function transformed(t: PlacedTooth): Float32Array {
  const out = new Float32Array(t.pos.length);
  for (let i = 0; i < out.length; i += 3) {
    const q = applyV(t.T, [t.pos[i], t.pos[i + 1], t.pos[i + 2]]);
    out[i] = q[0];
    out[i + 1] = q[1];
    out[i + 2] = q[2];
  }
  return out;
}

const DEG = Math.PI / 180;
/** How far a posterior tooth is let out of its neighbours' level to reach the antagonist (mm): further where they are far. */
const REACH: Record<IdealTooth['site'], number> = { between: 1.2, tooth: 0.6, end: 3, arch: 5 };

/** Close a tooth onto the antagonist (occlusal frame); `h`: how far it went up, `room`: the way left to it. */
function close(T0: Affine, sh: LibShape, src: Float32Array, fdi: number, up: number, hf: HeightField, ax: { md: Vec3; bl: Vec3; oc: Vec3; centre: Vec3 }, reach: number): { T: Affine; h: number; contact: boolean | null; room: number } {
  const front = fdi % 10 <= 3;
  // the points that can meet the antagonist: the crown's upper part
  const pts: number[] = [];
  for (let i = 0; i < src.length; i += 3) if (up * src[i + 2] > sh.top - 5) pts.push(src[i], src[i + 1], src[i + 2]);
  const n = pts.length / 3;
  const P = new Float64Array(pts.length);
  for (let i = 0; i < n; i++) {
    const q = applyV(T0, [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]);
    P[i * 3] = q[0] - ax.centre[0];
    P[i * 3 + 1] = q[1] - ax.centre[1];
    P[i * 3 + 2] = q[2] - ax.centre[2];
  }
  const move = (p: Pose): Affine => {
    const turn = fromRot(mul3(axisAngle(ax.md, p[2] * DEG), mul3(axisAngle(ax.bl, p[3] * DEG), axisAngle(ax.oc, p[4] * DEG))));
    const d = add(scale(ax.bl, p[0]), scale(ax.oc, p[1]));
    return [turn[0], turn[1], turn[2], d[0], turn[4], turn[5], turn[6], d[1], turn[8], turn[9], turn[10], d[2]];
  };
  const q = new Float64Array(n);
  /** clearances to the antagonist, ascending (points without one opposite left out) */
  const clear = (p: Pose): Float64Array => {
    const M = move(p);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      const h = hf.at(M[0] * x + M[1] * y + M[2] * z + M[3] + ax.centre[0], M[4] * x + M[5] * y + M[6] * z + M[7] + ax.centre[1]);
      if (h !== h) continue;
      const d = up * (h - (M[8] * x + M[9] * y + M[10] * z + M[11] + ax.centre[2]));
      q[m++] = d;
    }
    return q.subarray(0, m).sort();
  };
  const first = clear([0, 0, 0, 0, 0]);
  if (first.length < n * 0.15) return { T: T0, h: 0, contact: null, room: Infinity };
  // (a few points may reach in by a hair: scans are not smooth to the last triangle)
  const kth = (c: Float64Array) => c[Math.min(c.length - 1, 3)];
  const cost = (p: Pose): number => {
    const c = clear(p);
    if (c.length < 10) return 1e6;
    const k = kth(c);
    let e = (p[0] / 0.7) ** 2 + (p[2] / 5) ** 2 + (p[3] / 4) ** 2 + (p[4] / 5) ** 2;
    if (front) return e + (p[1] / 0.35) ** 2 + 60 * Math.min(0, k) ** 2;
    // closed until it touches; then as evenly as possible (the nearest tenth of the points)
    const h = p[1] + Math.min(k, reach);
    e += (h / Math.max(0.8, reach / 1.5)) ** 2;
    const m = Math.max(4, Math.round(c.length * 0.12));
    let a = 0;
    for (let i = 0; i < m; i++) a += Math.min(1.5, Math.max(0, c[i] - k));
    return e + (6 * a) / m;
  };
  let p: Pose = [0, 0, 0, 0, 0];
  let best = cost(p);
  const step: Pose = front ? [0.5, 0.25, 3, 2, 3] : [0.4, 0, 3, 2, 3];
  for (let k = 1, it = 0; it < 14 && k > 0.12; it++) {
    let any = false;
    for (let v = 0; v < 5; v++)
      for (const sg of [1, -1]) {
        if (!step[v]) continue;
        const g = p.slice() as Pose;
        g[v] += sg * step[v] * k;
        if (Math.abs(g[0]) > 2 || Math.abs(g[2]) > 12 || Math.abs(g[3]) > 10 || Math.abs(g[4]) > 12) continue;
        const c = cost(g);
        if (c < best - 1e-6) {
          best = c;
          p = g;
          any = true;
          break;
        }
      }
    if (!any) k *= 0.5;
  }
  let k = kth(clear(p));
  if (front) {
    // still reaching in: further forward (upper) or back (lower), then shorter
    for (let i = 0; i < 12 && k < 0; i++) {
      p[0] += up < 0 ? 0.1 : -0.1;
      k = kth(clear(p));
    }
    if (k < 0) p[1] += k;
  } else if (k <= reach) p[1] += k;
  k = kth(clear(p));
  const M = move(p);
  // about the tooth's centre
  const C: Affine = [1, 0, 0, ax.centre[0], 0, 1, 0, ax.centre[1], 0, 0, 1, ax.centre[2]], Ci: Affine = [1, 0, 0, -ax.centre[0], 0, 1, 0, -ax.centre[1], 0, 0, 1, -ax.centre[2]];
  return { T: compose(C, compose(M, compose(Ci, T0))), h: p[1], contact: k < 0.1, room: Math.max(0, k) };
}

const mul3 = (A: number[], B: number[]) => {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
  return o;
};
