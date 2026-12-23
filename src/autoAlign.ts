// Automatic alignment of an intraoral scan: which jaw it shows, where its teeth are, and which teeth
// of the CBCT they are – without a starting position. The crowns of the scan (what stands out of the
// gum) are tried everywhere on the teeth of both jaws, turned all round; the best places are pulled
// in on the surface (ICP) and compared by how much of the crowns then lies on the CBCT's teeth. An
// arch shifted by one tooth fits visibly worse than the right place, and so does the other jaw.
// Runs in a worker (alignWorker.ts): nothing here touches the page.

import type { Vec3 } from './math';
import { Affine, apply, axisAngle, fromRot, rotV, rotateOnto } from './affine';
import { DistanceField, KdTree, icp, scanOcclusalAxis } from './register';

export type Jaw = 'upper' | 'lower';

/** One jaw of the CBCT: points of its surface (world mm) with outward normals. */
export interface JawSurface {
  jaw: Jaw;
  pts: Float32Array;
  nrm: Float32Array;
  /** its crowns, where they are searched (alignTargets.ts); the whole surface is used to fine-tune */
  crowns?: { pts: Float32Array; nrm: Float32Array };
}

export interface AutoAlignInput {
  /** the scan's vertices and outward normals, in its own coordinates */
  pos: Float32Array;
  nrm: Float32Array;
  jaws: JawSurface[];
  /** the patient's superior direction in the world */
  up: Vec3;
  /** positions to try as well (scan -> world): the file's own coordinates, scans already aligned */
  starts?: Affine[];
  /** a second, thorough search when the first is not sure (default true) */
  thorough?: boolean;
}

export interface JawFit {
  jaw: Jaw;
  T: Affine;
  /** share of the scan's crowns that lies on the CBCT surface, facing the same way (0…1) */
  score: number;
  /** the best score at another place of this jaw (e.g. shifted by a tooth) */
  runnerUp: number;
}

export interface AutoAlignResult {
  /** the best fit on each jaw, best jaw first */
  fits: JawFit[];
  /** crown points of the scan used (scan coordinates) */
  crowns: { pos: Float32Array; nrm: Float32Array };
}

// ---- crowns of the scan ----------------------------------------------------------------------

/** seen from the occlusal side: cells (mm), and how far around a point the gum beside a crown is looked for */
const CELL = 0.5;
const AROUND = 7;
/** a crown stands at least this far out of what is around it (mm); its sides are used this far down */
const STANDS_OUT = 2.5;
const CROWN_DEPTH = 5.5;

/**
 * The scan's crowns: the points near the top of whatever stands out of its surroundings, seen along
 * the occlusal axis. A flat palate, the floor of the mouth and flat gum do not stand out, the gum just
 * below the crowns lies deeper than their sides are used. (What is left of the gum does no harm: the
 * right place is the one where most of the points lie on the teeth.)
 */
export function crownPoints(pos: Float32Array, nrm: Float32Array, axis: Vec3, max = 6000): { pos: Float32Array; nrm: Float32Array } {
  const R = rotateOnto(axis, [0, 0, 1]);
  const n = pos.length / 3;
  const q = new Float32Array(pos.length);
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    const a = (q[i] = R[0] * x + R[1] * y + R[2] * z), b = (q[i + 1] = R[3] * x + R[4] * y + R[5] * z);
    q[i + 2] = R[6] * x + R[7] * y + R[8] * z;
    if (a < a0) a0 = a;
    if (a > a1) a1 = a;
    if (b < b0) b0 = b;
    if (b > b1) b1 = b;
  }
  const w = Math.ceil((a1 - a0) / CELL) + 1, h = Math.ceil((b1 - b0) / CELL) + 1;
  const top = new Float32Array(w * h).fill(-Infinity);
  const low = new Float32Array(w * h).fill(Infinity);
  const cellOf = (i: number) => Math.round((q[i] - a0) / CELL) + w * Math.round((q[i + 1] - b0) / CELL);
  for (let i = 0; i < pos.length; i += 3) {
    const c = cellOf(i);
    if (q[i + 2] > top[c]) top[c] = q[i + 2];
    if (q[i + 2] < low[c]) low[c] = q[i + 2];
  }
  const r = Math.round(AROUND / CELL);
  const peak = slide(top, w, h, r, true);
  const base = slide(low, w, h, r, false);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = cellOf(i * 3);
    if (peak[c] - base[c] >= STANDS_OUT && q[i * 3 + 2] > peak[c] - CROWN_DEPTH && q[i * 3 + 2] > base[c] + 1) keep.push(i);
  }
  return pick(pos, nrm, keep, max);
}

/** Largest (or smallest) value in the square of `r` cells around each cell (empty cells are ±Infinity). */
function slide(src: Float32Array, w: number, h: number, r: number, largest: boolean): Float32Array {
  const run = (from: Float32Array, len: number, lines: number, step: number, next: number) => {
    const out = new Float32Array(from.length);
    const q = new Int32Array(len);
    for (let l = 0; l < lines; l++) {
      const o = l * next;
      let head = 0, tail = 0;
      for (let i = 0; i < len + r; i++) {
        if (i < len) {
          const v = from[o + i * step];
          while (tail > head && (largest ? from[o + q[tail - 1] * step] <= v : from[o + q[tail - 1] * step] >= v)) tail--;
          q[tail++] = i;
        }
        if (i >= r) {
          while (q[head] < i - 2 * r) head++;
          out[o + (i - r) * step] = from[o + q[head] * step];
        }
      }
    }
    return out;
  };
  return run(run(src, w, h, 1, w), h, w, w, 1);
}

/** Evenly spread picks (one per cell of space, then thinned) of the listed points. */
function pick(pos: Float32Array, nrm: Float32Array, keep: number[], max: number): { pos: Float32Array; nrm: Float32Array } {
  let cell = 0.4;
  let sel = keep;
  while (sel.length > max) {
    const seen = new Set<number>();
    sel = keep.filter((i) => {
      const k = Math.floor(pos[i * 3] / cell + 2048) + 4096 * (Math.floor(pos[i * 3 + 1] / cell + 2048) + 4096 * Math.floor(pos[i * 3 + 2] / cell + 2048));
      return seen.has(k) ? false : (seen.add(k), true);
    });
    cell *= 1.2;
  }
  const p = new Float32Array(sel.length * 3), m = new Float32Array(sel.length * 3);
  sel.forEach((i, o) => {
    for (let k = 0; k < 3; k++) (p[o * 3 + k] = pos[i * 3 + k]), (m[o * 3 + k] = nrm[i * 3 + k]);
  });
  return { pos: p, nrm: m };
}

/** `k` of the points, evenly through the list (which runs through the mesh in no particular order). */
function some(c: { pos: Float32Array; nrm: Float32Array }, k: number): { pos: Float32Array; nrm: Float32Array } {
  const n = c.pos.length / 3;
  if (n <= k) return c;
  const p = new Float32Array(k * 3), m = new Float32Array(k * 3);
  // (a stride coprime to nothing in particular: the golden ratio spreads the picks)
  for (let i = 0; i < k; i++) {
    const j = Math.floor(((i * 0.61803398875) % 1) * n) * 3;
    for (let a = 0; a < 3; a++) (p[i * 3 + a] = c.pos[j + a]), (m[i * 3 + a] = c.nrm[j + a]);
  }
  return { pos: p, nrm: m };
}

// ---- the search ------------------------------------------------------------------------------

/** a crown point counts fully on the surface and falls off with this distance (mm) */
const NEAR = 0.5;

/** Share of the points lying on the surface and facing the same way. */
export function onSurface(c: { pos: Float32Array; nrm: Float32Array }, T: Affine, tree: KdTree, nrm: Float32Array): number {
  const p = [0, 0, 0];
  let s = 0;
  for (let i = 0; i < c.pos.length; i += 3) {
    apply(T, c.pos[i], c.pos[i + 1], c.pos[i + 2], p);
    const j = tree.nearest(p[0], p[1], p[2], 2.25) * 3;
    if (j < 0) continue;
    const n = rotV(T, [c.nrm[i], c.nrm[i + 1], c.nrm[i + 2]]);
    if (n[0] * nrm[j] + n[1] * nrm[j + 1] + n[2] * nrm[j + 2] < 0.6) continue;
    const plane = Math.abs((p[0] - tree.pts[j]) * nrm[j] + (p[1] - tree.pts[j + 1]) * nrm[j + 1] + (p[2] - tree.pts[j + 2]) * nrm[j + 2]);
    s += Math.exp(-((plane / NEAR) ** 2));
  }
  return s / (c.pos.length / 3);
}

interface Cand {
  T: Affine;
  s: number;
}

/** Mean distance between where two positions put the same points. */
function apart(A: Affine, B: Affine, probe: Float32Array): number {
  const a = [0, 0, 0], b = [0, 0, 0];
  let s = 0;
  for (let i = 0; i < probe.length; i += 3) {
    apply(A, probe[i], probe[i + 1], probe[i + 2], a);
    apply(B, probe[i], probe[i + 1], probe[i + 2], b);
    s += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  return s / (probe.length / 3);
}

/** The best of `list` (sorted) that lie at least `gap` mm apart. */
function distinct(list: Cand[], probe: Float32Array, gap: number, max: number): Cand[] {
  const out: Cand[] = [];
  for (const c of list) {
    if (out.some((o) => apart(o.T, c.T, probe) < gap)) continue;
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

/** How thoroughly to search: the second one for a section of a few teeth the first did not place. */
interface Effort {
  yaws: number;
  tilts: number[];
  step: number;
  points: number;
  spots: number;
  tries: number;
}
const QUICK = (sure: boolean): Effort => ({ yaws: 36, tilts: sure ? [-10, 0, 10] : [-24, -12, 0, 12, 24], step: 3, points: 90, spots: 4, tries: 160 });
const DEEP: Effort = { yaws: 45, tilts: [-27, -18, -9, 0, 9, 18, 27], step: 2, points: 90, spots: 4, tries: 450 };

function fitJaw(c: { pos: Float32Array; nrm: Float32Array }, axis: Vec3, eff: Effort, jaw: JawSurface, o: AutoAlignInput, progress: (f: number) => void): JawFit | null {
  if (jaw.pts.length < 300) return null;
  const near = jaw.crowns && jaw.crowns.pts.length >= 300 ? jaw.crowns : jaw;
  const target = { ...near, tree: new KdTree(near.pts) };
  const full = near === jaw ? target : { pts: jaw.pts, nrm: jaw.nrm, tree: new KdTree(jaw.pts) };
  const df = new DistanceField(near.pts, 1, 6);
  const dir: Vec3 = jaw.jaw === 'upper' ? [-o.up[0], -o.up[1], -o.up[2]] : o.up;
  const quick = some(c, eff.points), light = some(c, 160), medium = some(c, 500), probe = some(c, 12).pos;
  const n = quick.pos.length / 3;
  const mid = [0, 0, 0];
  for (let i = 0; i < c.pos.length; i++) mid[i % 3] += c.pos[i] / (c.pos.length / 3);
  // distances, clipped, in the grid's own steps
  const CLIP = 4;
  const { nx, ny, nz } = df;
  const nxy = nx * ny;
  const D = df.d;
  const u: Vec3 = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const { tilts, yaws: YAWS, step: STEP, spots: SPOTS } = eff;
  const e1 = perp(dir, u), e2: Vec3 = [dir[1] * e1[2] - dir[2] * e1[1], dir[2] * e1[0] - dir[0] * e1[2], dir[0] * e1[1] - dir[1] * e1[0]];
  const R0 = rotateOnto(axis, dir);
  const rad = Math.PI / 180;
  const list: Cand[] = [];
  const P = new Float64Array(n * 3);
  for (let y = 0; y < YAWS; y++) {
    const Ry = mul(axisAngle(dir, y * (360 / YAWS) * rad), R0);
    for (const ta of tilts)
      for (const tb of tilts) {
        const R = mul(mul(axisAngle(e1, ta * rad), axisAngle(e2, tb * rad)), Ry);
        for (let i = 0; i < n; i++) {
          const a = quick.pos[i * 3] - mid[0], b = quick.pos[i * 3 + 1] - mid[1], d = quick.pos[i * 3 + 2] - mid[2];
          for (let k = 0; k < 3; k++) P[i * 3 + k] = R[k * 3] * a + R[k * 3 + 1] * b + R[k * 3 + 2] * d + 0.5;
        }
        // the best few places for this turn (a section of a few teeth fits roughly in many)
        const spots: { s: number; g: number[] }[] = [];
        let worst = Infinity;
        for (let gk = 6; gk < nz - 6; gk += STEP)
          for (let gj = 6; gj < ny - 6; gj += STEP)
            for (let gi = 6; gi < nx - 6; gi += STEP) {
              let s = 0;
              for (let i = 0; i < n && s < worst; i++) {
                const a = (P[i * 3] + gi) | 0, b = (P[i * 3 + 1] + gj) | 0, d = (P[i * 3 + 2] + gk) | 0;
                if (a < 0 || b < 0 || d < 0 || a >= nx || b >= ny || d >= nz) s += CLIP;
                else {
                  const v = D[a + b * nx + d * nxy];
                  s += v < CLIP ? v : CLIP;
                }
              }
              if (s >= worst) continue;
              spots.push({ s, g: [gi, gj, gk] });
              if (spots.length > SPOTS) spots.sort((x, y2) => x.s - y2.s).length = SPOTS;
              if (spots.length === SPOTS) worst = Math.max(...spots.map((x) => x.s));
            }
        for (const { s, g } of spots) {
          const t: Vec3 = [0, 1, 2].map((k) => df.o[k] + g[k] - (R[k * 3] * mid[0] + R[k * 3 + 1] * mid[1] + R[k * 3 + 2] * mid[2])) as Vec3;
          list.push({ T: fromRot(R, t), s: s / n });
        }
      }
    progress((0.4 * (y + 1)) / YAWS);
  }
  list.sort((a, b) => a.s - b.s);
  // (a given position in which this jaw's teeth would point the wrong way is one of the other jaw)
  const facing = (T: Affine) => {
    const a = rotV(T, axis);
    return a[0] * dir[0] + a[1] * dir[1] + a[2] * dir[2] > 0.5;
  };
  const starts = [...(o.starts ?? []).filter(facing), ...distinct(list, probe, 2.5, eff.tries).map((x) => x.T)];
  // pulled in on the surface with a few points, judged by what then lies on it; the better ones again with more
  const rough = starts.map((T0, i) => {
    const T = icp(light.pos, light.nrm, T0, target as never, { signed: true, gate0: 4, coarseIterations: 15, iterations: 5, gate1: 1 });
    progress(0.4 + (0.35 * (i + 1)) / starts.length);
    return { T, s: onSurface(medium, T, target.tree, target.nrm) };
  });
  rough.sort((a, b) => b.s - a.s);
  const better = distinct(rough, probe, 1, eff.tries > 300 ? 40 : 24);
  const pulled = better.map((c0, i) => {
    let T = icp(medium.pos, medium.nrm, c0.T, target as never, { signed: true, gate0: 3, coarseIterations: 15, iterations: 10, gate1: 1 });
    T = icp(medium.pos, medium.nrm, T, target as never, { signed: true, gate0: 1.5, coarseIterations: 5, iterations: 10, gate1: 0.8 });
    progress(0.75 + (0.2 * (i + 1)) / better.length);
    return { T, s: onSurface(medium, T, target.tree, target.nrm) };
  });
  pulled.sort((a, b) => b.s - a.s);
  const top = distinct(pulled, probe, 1.5, 4);
  const fine = some(c, 4000);
  const done = top.map(({ T }) => {
    const F = icp(fine.pos, fine.nrm, T, full as never, { signed: true, coarseIterations: 0, iterations: 30, gate1: 0.6 });
    return { T: F, s: onSurface(fine, F, full.tree, full.nrm) };
  });
  done.sort((a, b) => b.s - a.s);
  const best = done[0];
  const other = done.find((d) => apart(d.T, best.T, probe) > 1.5);
  progress(1);
  return { jaw: jaw.jaw, T: best.T, score: best.s, runnerUp: other?.s ?? 0 };
}

const mul = (A: number[], B: number[]) => {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
  return o;
};
function perp(d: Vec3, u: Vec3): Vec3 {
  const k = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
  const e: Vec3 = [u[0] - k * d[0], u[1] - k * d[1], u[2] - k * d[2]];
  const l = Math.hypot(...e);
  return [e[0] / l, e[1] / l, e[2] / l];
}

export function autoAlign(o: AutoAlignInput, onProgress: (f: number) => void = () => {}): AutoAlignResult {
  const occ = scanOcclusalAxis(o.pos, o.nrm);
  // a solid model (with a base) faces all ways: its teeth are on one of its flat sides
  const solid = occ.oneSided < 0.12;
  const f = occ.flat;
  const sides = (solid ? [f, [-f[0], -f[1], -f[2]] as Vec3] : [occ.axis]).map((axis) => ({ axis, crowns: crownPoints(o.pos, o.nrm, axis) }));
  const usable = sides.filter((s) => s.crowns.pos.length >= 300);
  if (!usable.length) return { fits: [], crowns: sides[0].crowns };
  type Run = { fits: JawFit[]; crowns: AutoAlignResult['crowns'] };
  const run = (eff: Effort, from: number, to: number): Run => {
    const runs = usable.map(({ axis, crowns }, k) => {
      const fits: JawFit[] = [];
      o.jaws.forEach((j, i) => {
        const fit = fitJaw(crowns, axis, eff, j, o, (p) => onProgress(from + ((to - from) * (k + (i + p) / o.jaws.length)) / usable.length));
        if (fit) fits.push(fit);
      });
      return { fits: fits.sort((a, b) => b.score - a.score), crowns };
    });
    return runs.sort((a, b) => (b.fits[0]?.score ?? 0) - (a.fits[0]?.score ?? 0))[0];
  };
  let best = run(QUICK(solid || occ.confident), 0, 0.5);
  if (best.fits.length && !isSure(best.fits) && o.thorough !== false) {
    const more = run(DEEP, 0.5, 1);
    if (more.fits[0].score > best.fits[0].score) best = more;
  }
  onProgress(1);
  return best;
}

/** Whether the best fit is clearly the right one: enough of the crowns on the surface, and more than anywhere else. */
export function isSure(fits: JawFit[]): boolean {
  const [a, b] = fits;
  return !!a && a.score >= 0.45 && a.score - Math.max(a.runnerUp, b?.score ?? 0) >= 0.08;
}
