// Reading the dental arch in the jaw scans: where the occlusal plane lies, which teeth are there,
// which spaces are empty and the line the crowns stand on. The waxup sets its teeth up from it
// (idealPose.ts). Works on the scan of either jaw or, better, on both.
//
// 1. Occlusal plane: a plate laid on the crowns – the plane through three of the highest points
//    that most other high points touch without standing through it.
// 2. The tooth library's arch (both jaws share one occlusal plane) is matched to the scans as a
//    whole – turned, moved and scaled – by how well the library's occlusal surfaces lie on the
//    scanned ones. Teeth that are missing simply find nothing; the others hold the arch in place.
// 3. Along that arch every cross-section shows a crown (its middle and width) or none; crowns are
//    narrow where they touch. The teeth are told apart by the sequence of tooth widths that fits
//    these narrow places best (dynamic programming over the FDI positions).
//
// Everything is measured in the occlusal frame: x patient left, y posterior, z superior, z = 0 the
// occlusal plane. Plain arithmetic: runs in node (tests) and in the page.

import { ArchCurve } from '../curve';
import { Frame, Vec2, Vec3, add, clamp, cross, dot, normalize, scale, sub } from '../math';
import { Affine } from '../affine';
import { HeightField, JawFrame } from './occlusion';
import { Jaw, ToothLibrary, ToothTemplate, jawOrder } from './library';
import { libAxes } from './chain';

/** A surface in world coordinates (a scan placed in the CBCT). */
export interface Surface {
  pos: Float32Array;
  idx: Uint32Array;
}

/** Origin and axes (x left, y posterior, z superior) of the occlusal frame, in the world. */
export interface OccFrame {
  O: Vec3;
  F: Frame;
}

/** How the library arch lies in the occlusal frame: turned (radians), scaled, moved (mm). */
export interface ArchFit {
  yaw: number;
  pitch: number;
  roll: number;
  /** size across (x) and along (y) – arches differ in shape, wide or narrow, more than teeth do */
  kx: number;
  ky: number;
  x: number;
  y: number;
  z: number;
}

/** The plate on a jaw's own crowns: its height (towards the opposing jaw) over the occlusal frame's plane. */
export type Level = (a: number, b: number) => number;

/** A tooth found on a scan. */
export interface ReadTooth {
  fdi: number;
  /** from / to along the jaw's arch curve: its contacts with the neighbours (mm) */
  s0: number;
  s1: number;
  /** middle of the crown across the arch, from the curve (+ buccal) and its width there */
  mid: number;
  width: number;
  /** its highest point towards the opposing jaw (mm from the jaw's plate, + = beyond it) */
  top: number;
}

export interface JawReading {
  jaw: Jaw;
  /** the scan as heights over the occlusal plane (null: no scan of this jaw) */
  field: HeightField | null;
  fit: ArchFit;
  /** the line the crowns (and, between them, the empty spaces) stand on */
  curve: ArchCurve;
  /** the plate on this jaw's crowns: height towards the opposing jaw over the frame's plane */
  level: Level;
  /** the teeth of the scan, in arch order */
  teeth: ReadTooth[];
  /** arch position of every FDI position (its middle), present or not */
  at: Map<number, number>;
}

export interface ArchReading {
  frame: OccFrame;
  jaws: Record<Jaw, JawReading>;
}

/** What the scans show before the teeth are named (the slow part: once per scan and position). */
export interface ArchSurvey {
  frame: OccFrame;
  jaws: Record<Jaw, JawSurvey>;
}
interface JawSurvey {
  field: HeightField | null;
  fit: ArchFit;
  curve: ArchCurve;
  /** the library's arch line in the occlusal frame (without crowns to follow) */
  plain: ArchCurve;
  sMid: number;
  level: Level;
  profile: Profile | null;
}

/** +1 for the lower jaw (its teeth point up), -1 for the upper one. */
export const upOf = (jaw: Jaw) => (jaw === 'lower' ? 1 : -1);

/**
 * The library's jaws are each laid with their front at y = 0; in occlusion the upper arch stands
 * this far in front of the lower one (mm, library size).
 */
export const UPPER_AHEAD = 1.2;

const BASE: ArchFit = { yaw: 0, pitch: 0, roll: 0, kx: 1, ky: 1, x: 0, y: 0, z: 0 };

/** Library coordinates of a jaw -> occlusal frame. */
export function fitAffine(f: ArchFit): Affine {
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(f.yaw), Math.sin(f.yaw), Math.cos(f.pitch), Math.sin(f.pitch), Math.cos(f.roll), Math.sin(f.roll)];
  // Rz(yaw) · Rx(pitch) · Ry(roll)
  const R = [cy * cr - sy * sp * sr, -sy * cp, cy * sr + sy * sp * cr, sy * cr + cy * sp * sr, cy * cp, sy * sr - cy * sp * cr, -cp * sr, sp, cp * cr];
  const { kx, ky } = f;
  const kz = sizeOf(f);
  return [R[0] * kx, R[1] * ky, R[2] * kz, f.x, R[3] * kx, R[4] * ky, R[5] * kz, f.y, R[6] * kx, R[7] * ky, R[8] * kz, f.z];
}

/** Size of the teeth in a fit. */
export const sizeOf = (f: ArchFit) => Math.sqrt(f.kx * f.ky);

/** Fit of a jaw's library coordinates from the fit shared by both jaws (the upper one lies ahead). */
function jawFit(f: ArchFit, jaw: Jaw): ArchFit {
  if (jaw === 'lower') return f;
  const d = UPPER_AHEAD * f.ky;
  return { ...f, x: f.x + Math.sin(f.yaw) * d, y: f.y - Math.cos(f.yaw) * d };
}

// ---- library ---------------------------------------------------------------------------------

export interface LibShape {
  tpl: ToothTemplate;
  /** arc length on the library arch, and across it, of the middle of the crown */
  s: number;
  off: number;
  /** middle of the crown across the arch at mid height, from the centroid (mm, + buccal) */
  mid: number;
  /** its middle along the arch, from the centroid */
  mdMid: number;
  /** mesio-distal size of the crown, and its bucco-lingual size at mid height */
  md: number;
  bl: number;
  /** highest point over the library's occlusal plane, and crown height */
  top: number;
  height: number;
}

export interface LibArch {
  curve: ArchCurve;
  mid: number;
  shape: Map<number, LibShape>;
}

/** Depth below the plate on the crowns (the library's: below their own tips) at which they are measured across the arch (mm). */
const MID_DEPTH = 4;

const libCache = new WeakMap<ToothLibrary, Record<Jaw, LibArch>>();
/** The library arches with the measures the scans are compared with. */
export function libArchOf(lib: ToothLibrary, jaw: Jaw): LibArch {
  let c = libCache.get(lib);
  if (!c) {
    c = { upper: measureLibrary(lib, 'upper'), lower: measureLibrary(lib, 'lower') };
    libCache.set(lib, c);
  }
  return c[jaw];
}

function measureLibrary(lib: ToothLibrary, jaw: Jaw): LibArch {
  const pts = lib.arch[jaw];
  const curve = new ArchCurve(pts);
  const mid = curve.nearest(0, Math.min(...pts.map((p) => p[1]))).s;
  const up = upOf(jaw);
  const shape = new Map<number, LibShape>();
  for (const fdi of jawOrder(jaw)) {
    const tpl = lib.teeth.get(fdi);
    if (!tpl) continue;
    const ax = libAxes(lib, tpl);
    const c = tpl.centroid;
    const n = curve.nearest(c[0], c[1]);
    const at = curve.at(n.s);
    const off = (c[0] - at.p[0]) * at.n[0] + (c[1] - at.p[1]) * at.n[1];
    const p = tpl.pos;
    let tip = -Infinity;
    for (let i = 2; i < p.length; i += 3) tip = Math.max(tip, up * p[i]);
    let m0 = Infinity, m1 = -Infinity, top = -Infinity, low = Infinity, h0 = Infinity, h1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const d: Vec3 = [p[i] - c[0], p[i + 1] - c[1], p[i + 2] - c[2]];
      const m = dot(d, ax.md), b = dot(d, ax.bl), u = up * p[i + 2];
      m0 = Math.min(m0, m);
      m1 = Math.max(m1, m);
      top = Math.max(top, u);
      low = Math.min(low, u);
      if (u > tip - MID_DEPTH) {
        h0 = Math.min(h0, b);
        h1 = Math.max(h1, b);
      }
    }
    shape.set(fdi, { tpl, s: n.s, off, mid: (h0 + h1) / 2, mdMid: (m0 + m1) / 2, md: m1 - m0, bl: h1 - h0, top, height: top - low });
  }
  return { curve, mid, shape };
}

// ---- surfaces as heights -----------------------------------------------------------------------

/** Room left round a scan's heights for waxup teeth beside it (mm). */
const PAD = 8;

/** Heights of a surface over a frame's x-y plane, kept on the side facing the opposing jaw. */
export function fieldOf(surfaces: Surface[], fr: OccFrame, jaw: Jaw, cell: number): HeightField | null {
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  const [ax, ay, az] = fr.F;
  for (const { pos } of surfaces)
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i] - fr.O[0], y = pos[i + 1] - fr.O[1], z = pos[i + 2] - fr.O[2];
      const a = x * ax[0] + y * ax[1] + z * ax[2], b = x * ay[0] + y * ay[1] + z * ay[2];
      if (a < a0) a0 = a;
      if (a > a1) a1 = a;
      if (b < b0) b0 = b;
      if (b > b1) b1 = b;
    }
  if (!(a1 > a0) || a1 - a0 > 400 || b1 - b0 > 400) return null;
  const jf: JawFrame = { O: fr.O, ax, ay, az, level: 0 };
  const hf = new HeightField(jf, jaw === 'lower', a0 - PAD, b0 - PAD, a1 + PAD, b1 + PAD, -1e6, 1e6, cell);
  for (const { pos, idx } of surfaces) hf.add(pos, idx);
  return hf;
}

/** Small deterministic random numbers (the same scan always reads the same). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- the occlusal plane ---------------------------------------------------------------------------

/** Plate on the crowns: u = p + q·a + r·b (u: height towards the opposing jaw), and how many tips touch it. */
function plate(hf: HeightField, up: number): { p: number; q: number; r: number; hits: number; c: Vec2 } | null {
  // local high points (2.5 mm around), on a 1 mm grid
  const b = hf.bounds;
  const nx = Math.floor(b.a1 - b.a0) + 1, ny = Math.floor(b.b1 - b.b0) + 1;
  const g = new Float32Array(nx * ny).fill(-Infinity);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      // (the highest of the cell's quarter points)
      for (const [da, db] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const h = hf.at(b.a0 + i + da, b.b0 + j + db);
        if (h === h) g[j * nx + i] = Math.max(g[j * nx + i], up * h);
      }
    }
  const tips: Vec3[] = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const v = g[j * nx + i];
      if (v === -Infinity) continue;
      let high = true;
      for (let dj = -2; dj <= 2 && high; dj++)
        for (let di = -2; di <= 2; di++) {
          const x = i + di, y = j + dj;
          if ((di || dj) && x >= 0 && y >= 0 && x < nx && y < ny && g[y * nx + x] > v) {
            high = false;
            break;
          }
        }
      if (high) tips.push([b.a0 + i + 0.5, b.b0 + j + 0.5, v]);
    }
  if (tips.length < 6) return null;
  const rnd = rng(7);
  let best: { p: number; q: number; r: number; score: number } | null = null;
  const tol = 1.3;
  for (let it = 0; it < 6000; it++) {
    const [A, B, C] = [0, 0, 0].map(() => tips[Math.floor(rnd() * tips.length)]);
    const det = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
    if (Math.abs(det) < 120) continue;
    const q = ((B[2] - A[2]) * (C[1] - A[1]) - (C[2] - A[2]) * (B[1] - A[1])) / det;
    const r = ((B[0] - A[0]) * (C[2] - A[2]) - (C[0] - A[0]) * (B[2] - A[2])) / det;
    if (Math.hypot(q, r) > 0.5) continue; // (more than about 27°)
    const p = A[2] - q * A[0] - r * A[1];
    let score = 0;
    for (const t of tips) {
      const d = t[2] - (p + q * t[0] + r * t[1]);
      if (d > 1.5) score -= 1.2;
      else if (Math.abs(d) < tol) score += 1 - Math.abs(d) / tol / 2;
    }
    if (!best || score > best.score) best = { p, q, r, score };
  }
  if (!best) return null;
  // the plane through all the tips that touch the plate
  let { p, q, r } = best;
  let hits = 0;
  let c: Vec2 = [0, 0];
  for (let it = 0; it < 4; it++) {
    const M = [0, 0, 0, 0, 0, 0], v = [0, 0, 0];
    hits = 0;
    c = [0, 0];
    for (const t of tips) {
      const d = t[2] - (p + q * t[0] + r * t[1]);
      if (Math.abs(d) > tol) continue;
      hits++;
      c[0] += t[0];
      c[1] += t[1];
      M[0] += 1;
      M[1] += t[0];
      M[2] += t[1];
      M[3] += t[0] * t[0];
      M[4] += t[0] * t[1];
      M[5] += t[1] * t[1];
      v[0] += t[2];
      v[1] += t[0] * t[2];
      v[2] += t[1] * t[2];
    }
    if (hits < 4) break;
    c = [c[0] / hits, c[1] / hits];
    const D = M[0] * (M[3] * M[5] - M[4] * M[4]) - M[1] * (M[1] * M[5] - M[4] * M[2]) + M[2] * (M[1] * M[4] - M[3] * M[2]);
    if (Math.abs(D) < 1e-6) break;
    p = (v[0] * (M[3] * M[5] - M[4] * M[4]) - M[1] * (v[1] * M[5] - M[4] * v[2]) + M[2] * (v[1] * M[4] - M[3] * v[2])) / D;
    q = (M[0] * (v[1] * M[5] - v[2] * M[4]) - v[0] * (M[1] * M[5] - M[4] * M[2]) + M[2] * (M[1] * v[2] - v[1] * M[2])) / D;
    r = (M[0] * (M[3] * v[2] - M[4] * v[1]) - M[1] * (M[1] * v[2] - v[1] * M[2]) + v[0] * (M[1] * M[4] - M[3] * M[2])) / D;
  }
  return { p, q, r, hits, c };
}

// ---- the library arch on the scans -------------------------------------------------------------

type Fields = Partial<Record<Jaw, HeightField>>;

/** Places of a scan that belong to crowns: less than 3 mm below the occlusal plane (a 1 mm grid). */
function crownPoints(hf: HeightField, up: number, z: Level): Vec2[] {
  const b = hf.bounds;
  const out: Vec2[] = [];
  for (let y = b.b0 + 0.5; y < b.b1; y++)
    for (let x = b.a0 + 0.5; x < b.a1; x++) {
      const h = hf.at(x, y);
      if (h === h && Math.abs(up * h - z(x, y) - 0.5) < 3.5) out.push([x, y]);
    }
  return out;
}

const thin = <T>(a: T[], n: number): T[] => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]));

/** Points of a jaw's library arch, from the second molar to the second molar. */
const archLines = new WeakMap<LibArch, Vec2[]>();
function archLine(L: LibArch, jaw: Jaw): Vec2[] {
  let l = archLines.get(L);
  if (!l) {
    const [q1, q2] = jaw === 'upper' ? [17, 27] : [47, 37];
    const s0 = L.shape.get(q1)!.s - 5, s1 = L.shape.get(q2)!.s + 5;
    l = Array.from({ length: 25 }, (_, i) => L.curve.position(s0 + ((s1 - s0) * i) / 24));
    archLines.set(L, l);
  }
  return l;
}

/** Mean squared distance (mm², up to 7 mm) of crown points from the library's arch line. */
function offLine(pts: Vec2[], line: Vec2[], f: ArchFit): number {
  const M = fitAffine(f);
  const n = line.length;
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    X[i] = M[0] * line[i][0] + M[1] * line[i][1] + M[3];
    Y[i] = M[4] * line[i][0] + M[5] * line[i][1] + M[7];
  }
  let sum = 0;
  for (const [x, y] of pts) {
    let best = 49;
    for (let i = 0; i + 1 < n; i++) {
      const ex = X[i + 1] - X[i], ey = Y[i + 1] - Y[i];
      const t = clamp(((x - X[i]) * ex + (y - Y[i]) * ey) / (ex * ex + ey * ey), 0, 1);
      const d = (x - X[i] - t * ex) ** 2 + (y - Y[i] - t * ey) ** 2;
      if (d < best) best = d;
    }
    sum += best;
  }
  return sum / Math.max(1, pts.length);
}

/** Improve a fit by trying steps in every parameter, halving them. */
function descend(f0: ArchFit, cost: (f: ArchFit) => number, steps: Partial<ArchFit>, rounds: number): ArchFit {
  let f = f0, best = cost(f0);
  const keys = Object.keys(steps) as (keyof ArchFit)[];
  let k = 1;
  for (let r = 0; r < rounds; r++) {
    let any = false;
    for (const key of keys)
      for (const sg of [1, -1]) {
        const g = { ...f, [key]: f[key] + sg * steps[key]! * k };
        const s = cost(g);
        if (s < best) {
          best = s;
          f = g;
          any = true;
          break;
        }
      }
    if (!any) k *= 0.6;
  }
  return f;
}

/** Weak wish for a usual arch: the library's size and shape, not turned much (mm²). */
const unusual = (f: ArchFit) => 0.5 * (((f.kx - 1.04) / 0.1) ** 2 + ((f.ky - 1) / 0.1) ** 2 + (f.yaw / 0.17) ** 2);

/** The library's arch line laid through the crowns of both jaws together. */
function matchArch(crowns: Partial<Record<Jaw, Vec2[]>>, lib: ToothLibrary): ArchFit {
  const sets = (Object.entries(crowns) as [Jaw, Vec2[]][]).filter(([, p]) => p.length > 10);
  const all = sets.flatMap(([, p]) => p);
  const cost = (n: number) => {
    const S = sets.map(([jaw, p]) => ({ jaw, p: thin(p, n), line: archLine(libArchOf(lib, jaw), jaw), w: p.length / all.length }));
    return (f: ArchFit) => S.reduce((a, q) => a + q.w * offLine(q.p, q.line, jawFit(f, q.jaw)), unusual(f));
  };
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const a0 = Math.min(...xs), a1 = Math.max(...xs), b0 = Math.min(...ys);
  const coarse = cost(60);
  const top: { f: ArchFit; c: number }[] = [];
  for (let yaw = -20; yaw <= 20; yaw += 10)
    for (const [kx, ky] of [[1, 1], [1.15, 1.05], [0.95, 0.9]])
      for (let x = a0 - 3; x <= a1 + 3; x += 3)
        for (let y = b0 - 15; y <= b0 + 15; y += 3) {
          const f = { ...BASE, yaw: (yaw * Math.PI) / 180, kx, ky, x, y };
          top.push({ f, c: coarse(f) });
        }
  top.sort((p, q) => p.c - q.c);
  const fine = cost(400);
  let best = { f: { ...BASE, x: (a0 + a1) / 2, y: b0 }, c: Infinity };
  for (const t of top.slice(0, 5)) {
    const f = descend(t.f, fine, { x: 1.5, y: 1.5, yaw: 0.08, kx: 0.05, ky: 0.05 }, 40);
    const c = fine(f);
    if (c < best.c) best = { f, c };
  }
  return best.f;
}

// ---- cross-sections along the arch -----------------------------------------------------------------

const DS = 0.25;

interface Profile {
  n: number;
  /** crown middle (from the curve, + buccal), width (0: no crown) and height, every DS mm */
  mid: Float32Array;
  width: Float32Array;
  top: Float32Array;
  /** how far the surface falls within 2 mm at the crown's two sides (mm): crowns fall steeply, gum does not */
  steep: Float32Array;
}

function profileOf(hf: HeightField, up: number, curve: ArchCurve, z: Level): Profile {
  const n = Math.floor(curve.length / DS) + 1;
  const mid = new Float32Array(n).fill(NaN), width = new Float32Array(n), top = new Float32Array(n).fill(NaN), steep = new Float32Array(n);
  const step = 0.2, half = 8;
  const m = Math.round((2 * half) / step) + 1;
  const u = new Float32Array(m);
  for (let k = 0; k < n; k++) {
    const cp = curve.at(k * DS);
    for (let i = 0; i < m; i++) {
      const d = -half + i * step;
      const a = cp.p[0] + cp.n[0] * d, b = cp.p[1] + cp.n[1] * d;
      const h = hf.at(a, b);
      u[i] = h === h ? up * h - z(a, b) : -Infinity;
    }
    // the run above mid crown height nearest to the curve (small breaks bridged)
    let bi = -1, bj = -1, bd = Infinity;
    for (let i = 0; i < m; ) {
      if (u[i] < -MID_DEPTH) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < m && (u[j + 1] >= -MID_DEPTH || (j + 3 < m && Math.max(u[j + 2], u[j + 3]) >= -MID_DEPTH))) j++;
      const c0 = -half + i * step, c1 = -half + j * step;
      const d = c0 > 0 ? c0 : c1 < 0 ? -c1 : 0;
      if (j - i >= 3 && d < bd) [bi, bj, bd] = [i, j, d];
      i = j + 1;
    }
    if (bi < 0 || bd > 4) continue;
    mid[k] = -half + ((bi + bj) / 2) * step;
    width[k] = (bj - bi) * step;
    let t = -Infinity;
    for (let i = bi; i <= bj; i++) t = Math.max(t, u[i]);
    top[k] = t;
    const e = Math.round(1 / step);
    const fall = (i: number, dir: 1 | -1) => {
      const x = u[clamp(i - dir * e, 0, m - 1)], y = u[clamp(i + dir * e, 0, m - 1)];
      // (nothing seen beyond the edge: an undercut beside a crown, or the end of the scan)
      return x > -Infinity ? (y > -Infinity ? Math.min(5, x - y) : 1.5) : 0;
    };
    steep[k] = fall(bi, -1) + fall(bj, 1);
  }
  return { n, mid, width, top, steep };
}

/**
 * The curve moved onto the middle of the crowns; between them it runs on evenly. Beyond the last
 * crown it goes the way it goes on the other side (the midline at `sMid`), or back to the usual arch.
 */
function followCrowns(curve: ArchCurve, pr: Profile, sMid: number): ArchCurve {
  const { n } = pr;
  // only full-width sections count: at the end of a crown they cut across its rounded corner
  const near = Math.round(3 / DS);
  const mids = new Float32Array(n).fill(NaN);
  const full = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    let w = 0;
    for (let i = Math.max(0, k - near); i <= Math.min(n - 1, k + near); i++) w = Math.max(w, pr.width[i]);
    full[k] = pr.width[k] > 0 && pr.width[k] >= 0.8 * w ? 1 : 0;
  }
  for (let k = 0; k < n; k++) {
    if (!full[k]) continue;
    let v = 0, c = 0;
    for (let i = Math.max(0, k - near); i <= Math.min(n - 1, k + near); i++) if (full[i]) (v += pr.mid[i]), c++;
    mids[k] = v / c;
  }
  const o = new Float32Array(n);
  const other = (i: number) => mids[clamp(Math.round((2 * sMid) / DS - i), 0, n - 1)];
  const beyond = (i: number, end: number) => {
    const fade = Math.exp(-(Math.abs(i - end) * DS) / 25);
    const a = other(i), b = other(end);
    return a === a && b === b ? a + (mids[end] - b) * fade : mids[end] * fade;
  };
  let last = -1;
  for (let k = 0; k <= n; k++) {
    if (k < n && !full[k]) continue;
    // fill the stretch since the last crown: straight between two crowns, fading out at the ends
    for (let i = last + 1; i < Math.min(k, n); i++) {
      if (last >= 0 && k < n) o[i] = mids[last] + ((mids[k] - mids[last]) * (i - last)) / (k - last);
      else if (last >= 0) o[i] = beyond(i, last);
      else if (k < n) o[i] = beyond(i, k);
    }
    if (k < n) o[k] = mids[k];
    last = k;
  }
  const sig = 3 / DS;
  const pts: Vec2[] = [];
  for (let s = 0; s <= curve.length + 0.01; s += 4) {
    const c = s / DS;
    let w = 0, v = 0;
    for (let i = Math.max(0, Math.round(c - 3 * sig)); i <= Math.min(n - 1, Math.round(c + 3 * sig)); i++) {
      const g = Math.exp(-0.5 * ((i - c) / sig) ** 2);
      w += g;
      v += g * o[i];
    }
    const cp = curve.at(s);
    const d = w ? v / w : 0;
    pts.push([cp.p[0] + cp.n[0] * d, cp.p[1] + cp.n[1] * d]);
  }
  return new ArchCurve(pts);
}

// ---- telling the teeth apart ----------------------------------------------------------------------

/**
 * The FDI positions along the curve: each is a tooth (from one narrow place to the next, about as
 * wide as the library's) or missing (a stretch without a crown, of any length down to nothing).
 */
function nameTeeth(pr: Profile, L: LibArch, order: number[], expect: Map<number, number>, k: number, wanted: ReadonlySet<number>): { cost: number; edges: number; teeth: { fdi: number; i0: number; i1: number; present: boolean }[] } {
  const { n, width } = pr;
  // how narrow the crowns are here, compared with the widest place within 4 mm on each side (0..1)
  const nar = new Float32Array(n);
  const R = Math.round(4 / DS);
  for (let i = 0; i < n; i++) {
    let l = 0, r = 0;
    for (let j = Math.max(0, i - R); j <= i; j++) l = Math.max(l, width[j]);
    for (let j = i; j <= Math.min(n - 1, i + R); j++) r = Math.max(r, width[j]);
    const w = Math.min(l, r) || Math.max(l, r);
    nar[i] = w ? clamp(1 - width[i] / w, 0, 1) : 1;
  }
  const occ = new Float32Array(n + 1);
  for (let i = 0; i < n; i++) occ[i + 1] = occ[i] + (width[i] > 0 ? 1 : 0);
  const edge = (i: number) => {
    let b = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) b = Math.max(b, nar[j]);
    return Math.min(1, b / 0.35);
  };
  const E = new Float32Array(n);
  for (let i = 0; i < n; i++) E[i] = edge(i);
  const INF = 1e9;
  const N = order.length;
  let cost = new Float64Array(n).fill(0);
  // (before the first tooth: crowns left out cost)
  for (let i = 0; i < n; i++) cost[i] = 0.15 * occ[i];
  const from: { prev: Int32Array; present: Uint8Array }[] = [];
  for (let t = 0; t < N; t++) {
    const fdi = order[t];
    const wl = (L.shape.get(fdi)?.md ?? 8) * k;
    const c0 = expect.get(fdi)! / DS;
    const next = new Float64Array(n).fill(INF);
    const prev = new Int32Array(n).fill(-1), present = new Uint8Array(n);
    const wMin = Math.round((0.7 * wl) / DS), wMax = Math.round((1.5 * wl) / DS), gMax = Math.round((1.7 * wl) / DS);
    // a tooth asked for is one that is missing, more likely than not
    const missing = wanted.has(fdi) || fdi % 10 === 8 ? 0 : 1.1;
    const there = wanted.has(fdi) ? 0.8 : fdi % 10 === 8 ? 2.5 : 0;
    for (let i = 0; i < n; i++) {
      const base = cost[i];
      if (base >= INF) continue;
      for (let w = 0; w <= gMax && i + w < n; w++) {
        const j = i + w;
        const full = occ[j] - occ[i];
        const cen = (i + j) / 2;
        const place = 0.25 * (((cen - c0) * DS) / 4) ** 2;
        const g = base + missing + 0.3 * full + 0.35 * ((w * DS - wl) / wl) ** 2 + place;
        if (g < next[j]) {
          next[j] = g;
          prev[j] = i;
          present[j] = 0;
        }
        if (w < wMin || w > wMax) continue;
        let inner = 0;
        const m = Math.round(w * 0.3);
        for (let q = i + m; q <= j - m; q++) inner = Math.max(inner, nar[q]);
        // no crown in its middle costs, a little space beside it hardly; its width is the crown's own
        const hollow = w - 2 * m - (occ[j - m] - occ[i + m]);
        const r = ((full * DS) / wl - 1) ** 2;
        const p = base + there + 1.2 * (1 - E[i]) + 1.2 * (1 - E[j]) + 2.5 * Math.max(0, inner - 0.12) + 0.25 * hollow + 0.04 * (w - full) + r / (0.02 + r / 4) + place;
        if (p < next[j]) {
          next[j] = p;
          prev[j] = i;
          present[j] = 1;
        }
      }
    }
    from.push({ prev, present });
    cost = next;
  }
  let end = 0, best = Infinity;
  for (let i = 0; i < n; i++) {
    const c = cost[i] + 0.15 * (occ[n] - occ[i]);
    if (c < best) [best, end] = [c, i];
  }
  const out: { fdi: number; i0: number; i1: number; present: boolean }[] = [];
  for (let t = N - 1, j = end; t >= 0; t--) {
    const i = from[t].prev[j];
    out.push({ fdi: order[t], i0: i, i1: j, present: !!from[t].present[j] });
    j = i;
  }
  out.reverse();
  // how clearly neighbouring crowns are set off from each other (a bare ridge has no such places)
  let e = 0, c = 0;
  for (let t = 0; t + 1 < out.length; t++)
    if (out[t].present && out[t + 1].present) {
      e += E[out[t].i1];
      c++;
    }
  return { cost: best, edges: c ? e / c : 0, teeth: out };
}

// ---- reading ------------------------------------------------------------------------------------------

export interface ReadOptions {
  lib: ToothLibrary;
  /** planning axes in the world (patient left, posterior, superior): roughly how the head is turned */
  F: Frame;
  scans: Partial<Record<Jaw, Surface[]>>;
  /** teeth about to be set up (most likely the missing ones) */
  wanted?: Iterable<number>;
}

/** Plate on the crowns of one jaw, as a frame. */
interface Plate {
  hits: number;
  frame: OccFrame;
}

function plateOf(scans: Surface[], F: Frame, jaw: Jaw): Plate | null {
  const s0 = scans[0].pos;
  const O0: Vec3 = [s0[0], s0[1], s0[2]];
  const up = upOf(jaw);
  const hf = fieldOf(scans, { O: O0, F }, jaw, 0.4);
  const pl = hf && plate(hf, up);
  if (!pl) return null;
  const { p, q, r, c } = pl;
  // plane z = up·(p + q a + r b)
  const w = (v: Vec3): Vec3 => add(add(scale(F[0], v[0]), scale(F[1], v[1])), scale(F[2], v[2]));
  const az = normalize(w([-up * q, -up * r, 1]));
  const ay = normalize(sub(F[1], scale(az, dot(F[1], az))));
  return { hits: pl.hits, frame: { O: add(O0, w([c[0], c[1], up * (p + q * c[0] + r * c[1])])), F: [cross(ay, az), ay, az] } };
}

/** Look at the scans of one or both jaws. Null: no crowns to go by. */
export function surveyArch(o: Omit<ReadOptions, 'wanted'>): ArchSurvey | null {
  // each jaw on its own first: a toothless one is no guide to the occlusal plane or the arch
  const alone = (['upper', 'lower'] as Jaw[]).flatMap((jaw) => {
    const scans = o.scans[jaw];
    const pl = scans?.length ? plateOf(scans, o.F, jaw) : null;
    if (!pl) return [];
    const survey = surveyIn(pl.frame, { [jaw]: scans }, [jaw], o.lib);
    return nameJaw(jaw, survey.jaws[jaw], o.lib, new Set()).teeth.length >= 3 ? [{ jaw, pl, survey }] : [];
  });
  if (!alone.length) return null;
  if (alone.length === 1 && !o.scans[alone[0].jaw === 'upper' ? 'lower' : 'upper']?.length) return alone[0].survey;
  alone.sort((a, b) => b.pl.hits - a.pl.hits);
  return surveyIn(alone[0].pl.frame, o.scans, alone.map((a) => a.jaw), o.lib);
}

/** Tell the teeth apart. `wanted`: teeth about to be set up (most likely the missing ones). */
export function nameArch(sv: ArchSurvey, lib: ToothLibrary, wanted: Iterable<number> = []): ArchReading {
  const w = new Set(wanted);
  const jaws = { upper: nameJaw('upper', sv.jaws.upper, lib, w), lower: nameJaw('lower', sv.jaws.lower, lib, w) };
  // a jaw without teeth of its own: its teeth opposite those of the other jaw
  for (const [a, b] of [['upper', 'lower'], ['lower', 'upper']] as [Jaw, Jaw][]) {
    if (jaws[a].teeth.length || !jaws[b].teeth.length) continue;
    const L = libArchOf(lib, b);
    const off = jaws[b].teeth.map((t) => (t.s0 + t.s1) / 2 - sv.jaws[b].sMid - (L.shape.get(t.fdi)!.s - L.mid)).sort((x, y) => x - y);
    const d = off[off.length >> 1];
    for (const [fdi, s] of jaws[a].at) jaws[a].at.set(fdi, s + d);
  }
  return { frame: sv.frame, jaws };
}

/** Read the arch of both jaws from the scan of one or both. Null: no crowns to go by. */
export function readArch(o: ReadOptions): ArchReading | null {
  const sv = surveyArch(o);
  return sv && nameArch(sv, o.lib, o.wanted);
}

/** Look at the jaws in an occlusal frame, going by the crowns of the `dentate` ones. */
function surveyIn(frame: OccFrame, scans: Partial<Record<Jaw, Surface[]>>, dentate: Jaw[], lib: ToothLibrary): ArchSurvey {
  const fields: Fields = {};
  const crowns: Partial<Record<Jaw, Vec2[]>> = {};
  // each jaw's own plate (the two meet at the occlusal plane, not always at the same tilt)
  const levels: Partial<Record<Jaw, Level>> = {};
  for (const jaw of ['upper', 'lower'] as Jaw[]) {
    const hf = scans[jaw]?.length ? fieldOf(scans[jaw]!, frame, jaw, 0.2) : null;
    if (!hf) continue;
    fields[jaw] = hf;
    if (!dentate.includes(jaw)) continue;
    const pl = plate(hf, upOf(jaw));
    const ok = pl && pl.hits >= 6 && Math.hypot(pl.q, pl.r) < 0.2 && Math.abs(pl.p) < 6;
    const level: Level = ok ? (a, b) => pl.p + pl.q * a + pl.r * b : () => 0;
    levels[jaw] = level;
    crowns[jaw] = crownPoints(hf, upOf(jaw), level);
  }
  const common = matchArch(crowns, lib);
  const survey = (jaw: Jaw) => surveyJaw(jaw, fields[jaw] ?? null, crowns[jaw] ?? null, levels[jaw] ?? (() => 0), lib, jawFit(common, jaw));
  return { frame, jaws: { upper: survey('upper'), lower: survey('lower') } };
}

/** `crowns`: null for a jaw without teeth (it follows the other one). */
function surveyJaw(jaw: Jaw, field: HeightField | null, crowns: Vec2[] | null, level: Level, lib: ToothLibrary, fit0: ArchFit): JawSurvey {
  const L = libArchOf(lib, jaw);
  let fit = fit0;
  if (crowns && crowns.length > 10) {
    // the jaw on its own, near the place both jaws agree on
    const line = archLine(L, jaw), pts = thin(crowns, 400);
    const off = (f: ArchFit) => ((f.x - fit0.x) / 2) ** 2 + ((f.y - fit0.y) / 2) ** 2 + ((f.yaw - fit0.yaw) / 0.07) ** 2 + ((f.kx - fit0.kx) / 0.08) ** 2 + ((f.ky - fit0.ky) / 0.08) ** 2;
    fit = descend(fit0, (f) => offLine(pts, line, f) + unusual(f) + 0.3 * off(f), { x: 1, y: 1, yaw: 0.04, kx: 0.03, ky: 0.03 }, 30);
  }
  const M = fitAffine(fit);
  const map = (p: Vec2): Vec2 => [M[0] * p[0] + M[1] * p[1] + M[3], M[4] * p[0] + M[5] * p[1] + M[7]];
  const plain = new ArchCurve(L.curve.ctrl.map(map));
  const middle = map(L.curve.position(L.mid));
  let curve = plain;
  let profile: Profile | null = null;
  if (field && crowns) {
    const up = upOf(jaw);
    profile = profileOf(field, up, curve, level);
    for (let it = 0; it < 2; it++) {
      curve = followCrowns(curve, profile, curve.nearest(...middle).s);
      profile = profileOf(field, up, curve, level);
    }
  }
  return { field, fit, curve, plain, sMid: curve.nearest(...middle).s, level, profile };
}

function nameJaw(jaw: Jaw, sv: JawSurvey, lib: ToothLibrary, wanted: ReadonlySet<number>): JawReading {
  const L = libArchOf(lib, jaw);
  const { field, fit, level, profile: pr } = sv;
  const order = jawOrder(jaw);
  /** where the teeth of the library's size would stand, from the midline outwards */
  const expect = (k: number) => new Map(order.map((fdi) => [fdi, sv.sMid + (L.shape.get(fdi)!.s - L.mid) * k]));
  const none = (): JawReading => ({ jaw, field, fit, curve: sv.plain, level, teeth: [], at: expect(1) });
  if (!pr) return none();
  // (the teeth a little smaller, as large as, or a little larger than the library's)
  const named = [0.93, 1, 1.07].map((k) => nameTeeth(pr, L, order, expect(k), k, wanted)).sort((a, b) => a.cost - b.cost)[0];
  if (named.edges < 0.45) return none();
  const teeth: ReadTooth[] = [];
  const at = new Map<number, number>();
  for (const t of named.teeth) {
    at.set(t.fdi, ((t.i0 + t.i1) / 2) * DS);
    if (!t.present) continue;
    // the crown itself between its narrow ends
    let i0 = t.i0, i1 = t.i1;
    while (i0 < i1 && !(pr.width[i0] > 0)) i0++;
    while (i1 > i0 && !(pr.width[i1] > 0)) i1--;
    let m = 0, wd = 0, c = 0;
    const tops: number[] = [];
    for (let i = i0; i <= i1; i++) {
      if (!(pr.width[i] > 0)) continue;
      tops.push(pr.top[i]);
      const f = (i - i0) / Math.max(1, i1 - i0);
      if (f < 0.25 || f > 0.75) continue;
      m += pr.mid[i];
      wd = Math.max(wd, pr.width[i]);
      c++;
    }
    if (!c) continue;
    // behind the last molar the gum pad stands as high as a crown, but without its steep sides
    const st = Array.from(pr.steep.subarray(i0, i1 + 1)).sort((a, b) => a - b);
    if (t.fdi % 10 >= 6 && st[st.length >> 1] < 4.2) continue;
    teeth.push({ fdi: t.fdi, s0: i0 * DS, s1: i1 * DS, mid: m / c, width: wd, top: Math.max(...tops) });
  }
  return { jaw, field, fit, curve: sv.curve, level, teeth, at };
}
