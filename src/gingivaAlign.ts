// Aligning a jaw without teeth: the scan of the gums (ridge and palate) on the CBCT, and the denture on
// the gums. In a CBCT taken with the mouth open or with cotton rolls, the gum has no surface that could
// be segmented (it runs into the lip, the cheek and the soft palate), but where air lies against it the
// edge between gum and air is sharp. So the scan is laid on that edge:
//   1. the places where gum meets air beneath the bone of the maxilla are collected,
//   2. the scan is searched on them (all turns about its axis, tilts, shifts),
//   3. the best places are fine-tuned on the grey values: every point of the scan looks along its own
//      direction for the step from gum to air; points without one (lip or cheek against the gum, the
//      scan's loose edges) take no part.
// The denture then goes on the gums by its fitting surface: the same shape seen from the other side.
// Without a scan of the gums, the denture's fitting surface is laid on the edge in the CBCT itself.
// It is an estimate for planning – gums give way, the bite of a denture settles.

import type { Vec3 } from './math';
import type { Volume } from './volume';
import { Affine, apply, axisAngle, compose, fromRot, invert, rotV } from './affine';
import { DistanceField, KdTree, Target, globalMatch, icp, scanOcclusalAxis, solve6, thinPoints } from './register';

export interface Surface {
  pos: Float32Array;
  idx: Uint32Array;
  nrm: Float32Array;
}

export interface Points {
  pts: Float32Array;
  nrm: Float32Array;
}

/** The grey values of air and of soft tissue in a CBCT (not calibrated: from its own histogram). */
export interface Greys {
  air: number;
  soft: number;
  /** half-way between them: the edge of the gum */
  edge: number;
  bone: number;
}

// ---- grey values -------------------------------------------------------------------

export function greysOf(vol: Volume): Greys {
  const bone = vol.boneThreshold();
  const { data } = vol;
  const lo = vol.min;
  const bins = 256;
  const h = new Float64Array(bins);
  const step = Math.max(1, Math.floor(data.length / 3_000_000));
  // (the padding round a cylinder-shaped scan is exactly the lowest value: not air)
  for (let i = 0; i < data.length; i += step) if (data[i] > lo && data[i] < bone) h[Math.min(bins - 1, Math.floor(((data[i] - lo) / (bone - lo)) * bins))]++;
  // the two peaks either side of the best split (Otsu)
  let n = 0, sum = 0;
  for (let b = 0; b < bins; b++) (n += h[b]), (sum += b * h[b]);
  let best = -1, cut = bins >> 1, nA = 0, sA = 0;
  for (let b = 0; b < bins - 1; b++) {
    nA += h[b];
    sA += b * h[b];
    if (!nA || nA === n) continue;
    const v = nA * (n - nA) * (sA / nA - (sum - sA) / (n - nA)) ** 2;
    if (v > best) (best = v), (cut = b);
  }
  const peak = (a: number, b: number) => {
    let at = a, top = -1;
    for (let i = a; i < b; i++) {
      let s = 0;
      for (let k = -5; k <= 5; k++) s += h[Math.max(0, Math.min(bins - 1, i + k))];
      if (s > top) (top = s), (at = i);
    }
    return lo + ((at + 0.5) / bins) * (bone - lo);
  };
  const air = peak(0, cut), soft = peak(cut, bins);
  return { air, soft, edge: (air + soft) / 2, bone };
}

/** Air stands far apart from soft tissue; two shades of tissue (hardly any air in the CBCT) do not. */
const hasAir = (g: Greys) => g.soft - g.air > 0.5 * (g.bone - g.soft);

// ---- where gum meets air beneath the maxilla ----------------------------------------

/** spacing of the grid the edge is taken from (mm): noise of the single voxels averaged out */
const GRID = 0.9;
/** gum and palate are not thicker than this (mm) */
const THICK = 9;
/** the mouth's air reaches at least this far below the palate or the ridge (mm) */
const ROOM = 4;

/**
 * Points where soft tissue meets air with bone close behind, looking away from `up` or sideways: the
 * palate and the ridge of the maxilla (and some of the nose, which the search tells apart by its shape).
 */
export function gumEdge(vol: Volume, up: Vec3, g: Greys): Points {
  const st = vol.spacing.map((s) => Math.max(1, Math.round(GRID / s)));
  const n = [0, 1, 2].map((k) => Math.floor(vol.dims[k] / st[k]));
  const d = st.map((s, k) => s * vol.spacing[k]);
  const [nx, ny, nz] = n;
  const v = new Float32Array(nx * ny * nz);
  const pad = new Uint8Array(v.length);
  const count = st[0] * st[1] * st[2];
  const bonePts: number[] = [];
  for (let z = 0, o = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++, o++) {
        let s = 0, p = 0;
        for (let c = 0; c < st[2]; c++)
          for (let b = 0; b < st[1]; b++) {
            const i = x * st[0] + vol.nx * (y * st[1] + b + vol.ny * (z * st[2] + c));
            for (let a = 0; a < st[0]; a++) (s += vol.data[i + a]), (p += +(vol.data[i + a] <= vol.min));
          }
        v[o] = s / count;
        // (nothing measured there: outside the round field of view)
        pad[o] = +(p > count / 2);
        if (v[o] >= g.bone) bonePts.push((x + 0.5) * d[0], (y + 0.5) * d[1], (z + 0.5) * d[2]);
      }
  const none = { pts: new Float32Array(0), nrm: new Float32Array(0) };
  if (bonePts.length < 300) return none;
  const bone = new DistanceField(Float32Array.from(bonePts), 1.2, THICK + 3);
  const at = (p: number[]) => {
    const i = [0, 1, 2].map((k) => Math.floor(p[k] / d[k]));
    return i.some((q, k) => q < 0 || q >= n[k]) ? -1 : i[0] + nx * (i[1] + ny * i[2]);
  };
  const pts: number[] = [], nrm: number[] = [];
  const step = [1, nx, nx * ny];
  for (let z = 1; z < nz - 1; z++)
    for (let y = 1; y < ny - 1; y++)
      for (let x = 1; x < nx - 1; x++) {
        const o = x + nx * (y + ny * z);
        if (v[o] < g.edge || v[o] >= g.bone || pad[o]) continue;
        // out of the tissue: down the grey values
        const m = step.map((s, k) => (v[o - s] - v[o + s]) / (2 * d[k]));
        const l = Math.hypot(m[0], m[1], m[2]);
        // (a clear step only)
        if (l * d[0] * 2 < 0.4 * (g.soft - g.air)) continue;
        const N = m.map((q) => q / l);
        const down = -(N[0] * up[0] + N[1] * up[1] + N[2] * up[2]);
        if (down < -0.35) continue;
        const c = [(x + 0.5) * d[0], (y + 0.5) * d[1], (z + 0.5) * d[2]];
        // the edge itself between this cell and the next one outwards
        const next = at(c.map((q, k) => q + N[k] * d[0]));
        if (next < 0 || pad[next] || v[next] >= g.edge) continue;
        const f = ((v[o] - g.edge) / Math.max(1, v[o] - v[next])) * d[0];
        const e = c.map((q, k) => q + N[k] * f);
        if (bone.sample(e[0], e[1], e[2]) > THICK) continue;
        // bone behind it, not in front (the floor of the nose, a sinus)
        let free = true;
        for (let t = 1; t <= ROOM / d[0] && free; t++) {
          const q = at(e.map((w, k) => w + N[k] * t * d[0]));
          free = q >= 0 && v[q] < g.edge && !pad[q];
        }
        if (!free) continue;
        pts.push(...e);
        nrm.push(...N);
      }
  return thinPoints(Float32Array.from(pts), Float32Array.from(nrm), 0.8);
}

// ---- the scan of the gums --------------------------------------------------------------

/** Exports repeat a point for every triangle: each vertex's first one at the same place. */
function samePlace(pos: Float32Array): Uint32Array {
  const nv = pos.length / 3;
  const id = new Uint32Array(nv);
  const seen = new Map<string, number>();
  for (let v = 0; v < nv; v++) {
    const k = `${Math.round(pos[v * 3] * 500)},${Math.round(pos[v * 3 + 1] * 500)},${Math.round(pos[v * 3 + 2] * 500)}`;
    const s = seen.get(k);
    if (s === undefined) seen.set(k, v);
    id[v] = s ?? v;
  }
  return id;
}

/** A scan's points at least `edge` mm inside its outer border (loose flaps, the cheek), one per `cell` mm. */
export function innerPoints(pos: Float32Array, idx: Uint32Array, nrm: Float32Array, edge: number, cell: number): Points {
  const nv = pos.length / 3;
  const id = samePlace(pos);
  const once = new Map<number, number>();
  for (let t = 0; t < idx.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = id[idx[t + k]], b = id[idx[t + ((k + 1) % 3)]];
      if (a === b) continue;
      const e = Math.min(a, b) * nv + Math.max(a, b);
      once.set(e, (once.get(e) ?? 0) + 1);
    }
  const rim: number[] = [];
  for (const [e, c] of once) if (c === 1) for (const v of [Math.floor(e / nv), e % nv]) rim.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
  const thin = thinPoints(pos, nrm, cell);
  if (!rim.length) return thin;
  const tree = new KdTree(Float32Array.from(rim));
  const keep: number[] = [];
  for (let i = 0; i < thin.pts.length; i += 3) if (tree.nearest(thin.pts[i], thin.pts[i + 1], thin.pts[i + 2], edge * edge) < 0) keep.push(i);
  return pick(thin, keep);
}

function pick(p: Points, at: number[]): Points {
  const out = { pts: new Float32Array(at.length * 3), nrm: new Float32Array(at.length * 3) };
  at.forEach((i, o) => (out.pts.set(p.pts.subarray(i, i + 3), o * 3), out.nrm.set(p.nrm.subarray(i, i + 3), o * 3)));
  return out;
}

const some = (p: Points, k: number): Points => {
  const n = p.pts.length / 3, s = Math.max(1, n / k);
  return pick(p, Array.from({ length: Math.min(n, k) }, (_, i) => Math.floor(i * s) * 3));
};

// ---- on the grey values ------------------------------------------------------------------

const STEP = 0.25;

/**
 * Along each point's own direction: how far outwards (mm, + = outwards) the step from gum to air is,
 * NaN when there is none within `reach` (the lip against the gum). `against`: the share of the points
 * that contradict the place – hanging in air with no gum behind them, or in bone.
 */
export function edgeOffsets(vol: Volume, p: Points, T: Affine, g: Greys, reach: number): { r: Float64Array; against: number } {
  const n = p.pts.length / 3;
  const r = new Float64Array(n);
  const m = Math.ceil((reach + 0.75) / STEP);
  const prof = new Float64Array(2 * m + 1);
  const q = [0, 0, 0];
  let against = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    apply(T, p.pts[j], p.pts[j + 1], p.pts[j + 2], q);
    const N = rotV(T, [p.nrm[j], p.nrm[j + 1], p.nrm[j + 2]]);
    for (let k = -m; k <= m; k++) prof[k + m] = vol.sample([q[0] + N[0] * k * STEP, q[1] + N[1] * k * STEP, q[2] + N[2] * k * STEP], NaN);
    r[i] = NaN;
    let best = Infinity;
    for (let k = 3; k <= 2 * m - 3; k++) {
      // the mean of 0.5 mm of gum before it and of air behind it: single noisy voxels do not count
      const inn = (prof[k - 1] + prof[k - 2] + prof[k - 3]) / 3, out = (prof[k + 1] + prof[k + 2] + prof[k + 3]) / 3;
      if (!(inn >= g.edge && out < g.edge && inn - out > 0.45 * (g.soft - g.air))) continue;
      const a = (prof[k - 1] + prof[k]) / 2, b = (prof[k] + prof[k + 1]) / 2;
      if (!(a >= g.edge && b < g.edge)) continue;
      const f = (k - m - 0.5 + (a - g.edge) / (a - b)) * STEP;
      if (Math.abs(f) <= reach && Math.abs(f) < Math.abs(best)) best = f;
    }
    if (best !== Infinity) r[i] = best;
    else {
      const inside = prof[Math.max(0, m - 4)], here = prof[m];
      if (inside < g.edge || here > g.bone + 0.5 * (g.bone - g.soft)) against++;
    }
  }
  return { r, against: against / Math.max(1, n) };
}

/** Moves the scan (rigidly) so its points lie on the step from gum to air; the reach closes in as it settles. */
export function refineOnGum(vol: Volume, p: Points, T0: Affine, g: Greys, reaches: number[]): Affine {
  let T = T0;
  const q = [0, 0, 0];
  for (const reach of reaches) {
    const { r } = edgeOffsets(vol, p, T, g, reach);
    const A = new Float64Array(36), b = new Float64Array(6);
    const soft = Math.max(0.25, reach / 4);
    let used = 0;
    // about the middle of the scan (steadier than about the corner of the volume)
    const c = middle(p.pts, T);
    for (let i = 0; i < r.length; i++) {
      if (Number.isNaN(r[i])) continue;
      const j = i * 3;
      apply(T, p.pts[j], p.pts[j + 1], p.pts[j + 2], q);
      const m = rotV(T, [p.nrm[j], p.nrm[j + 1], p.nrm[j + 2]]);
      const x = q[0] - c[0], y = q[1] - c[1], z = q[2] - c[2];
      const J = [y * m[2] - z * m[1], z * m[0] - x * m[2], x * m[1] - y * m[0], m[0], m[1], m[2]];
      const w = Math.abs(r[i]) < soft ? 1 : soft / Math.abs(r[i]);
      for (let a = 0; a < 6; a++) {
        b[a] += w * J[a] * r[i];
        for (let k = 0; k < 6; k++) A[a * 6 + k] += w * J[a] * J[k];
      }
      used++;
    }
    if (used < 60) return T;
    // (a little resistance: a direction nothing speaks for – along a smooth ridge – stays as it was)
    for (let a = 0; a < 6; a++) A[a * 6 + a] += a < 3 ? used * 0.5 : used * 0.002;
    const s = solve6(A, b);
    if (!s) return T;
    const ang = Math.hypot(s[0], s[1], s[2]);
    const R = ang > 1e-12 ? axisAngle([s[0] / ang, s[1] / ang, s[2] / ang], ang) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const about = compose(fromRot(R, [c[0] + s[3], c[1] + s[4], c[2] + s[5]]), [1, 0, 0, -c[0], 0, 1, 0, -c[1], 0, 0, 1, -c[2]]);
    T = compose(about, T);
  }
  return T;
}

function middle(pts: Float32Array, T: Affine): Vec3 {
  const c = [0, 0, 0], q = [0, 0, 0];
  for (let i = 0; i < pts.length; i += 3) {
    apply(T, pts[i], pts[i + 1], pts[i + 2], q);
    for (let k = 0; k < 3; k++) c[k] += q[k];
  }
  return c.map((v) => v / (pts.length / 3)) as Vec3;
}

export interface GumFit {
  T: Affine;
  /** share of the scan's points that see a step from gum to air (the others touch lip, cheek or cotton) */
  seen: number;
  /** of those: share within 0.5 mm of it, and their mean distance (mm) */
  within05: number;
  mean: number;
  /** share of the points that contradict the place */
  against: number;
  /** all together: higher is better */
  score: number;
}

export function gumFit(vol: Volume, p: Points, T: Affine, g: Greys): GumFit {
  const { r, against } = edgeOffsets(vol, p, T, g, 2);
  let seen = 0, near = 0, sum = 0;
  for (const v of r) {
    if (Number.isNaN(v)) continue;
    seen++;
    sum += Math.abs(v);
    if (Math.abs(v) <= 0.5) near++;
  }
  const n = Math.max(1, r.length);
  return { T, seen: seen / n, within05: near / Math.max(1, seen), mean: seen ? sum / seen : Infinity, against, score: near / n - against };
}

export interface GumResult {
  fit: GumFit;
  /** the next best place that is a different one (null: none) */
  next: GumFit | null;
  sure: boolean;
}

/** How far apart two places put the points (mean, mm). */
export function apart(A: Affine, B: Affine, pts: Float32Array): number {
  const a = [0, 0, 0], b = [0, 0, 0];
  let s = 0, n = 0;
  const step = Math.max(1, Math.floor(pts.length / 3 / 200)) * 3;
  for (let i = 0; i < pts.length; i += step, n++) {
    apply(A, pts[i], pts[i + 1], pts[i + 2], a);
    apply(B, pts[i], pts[i + 1], pts[i + 2], b);
    s += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  return s / Math.max(1, n);
}

const FINE = [2, 1.5, 1.5, 1.2, 1, 1, 1, 1];

/** Enough of the scan lies on the gum's edge to believe the place. */
const isGoodGum = (f: GumFit) => f.score > 0.35 && f.within05 > 0.6;

/** Fine-tunes a scan of the gums from where it is (placed by hand, a few mm off at most). */
export function tuneGum(vol: Volume, scan: Surface, T: Affine): (GumFit & { sure: boolean }) | null {
  const g = greysOf(vol);
  const p = innerPoints(scan.pos, scan.idx, scan.nrm, 2, 0.9);
  if (p.pts.length < 900 || !hasAir(g)) return null;
  const many = some(p, 4000);
  const fit = gumFit(vol, many, refineOnGum(vol, many, T, g, [3, 3, 2.5, 2, ...FINE]), g);
  return { ...fit, sure: isGoodGum(fit) };
}

/** Finds the scan of the upper gums (and palate) in the CBCT. `up`: towards the head. Null: no gum against air. */
export async function alignGum(vol: Volume, up: Vec3, scan: Surface, onProgress: (f: number) => void = () => {}): Promise<GumResult | null> {
  const g = greysOf(vol);
  if (!hasAir(g)) return null;
  const edge = gumEdge(vol, up, g);
  if (edge.pts.length < 900) return null;
  onProgress(0.08);
  const p = innerPoints(scan.pos, scan.idx, scan.nrm, 2, 0.9);
  if (p.pts.length < 900) return null;
  const { axis } = scanOcclusalAxis(p.pts, p.nrm);
  const target = new Target(edge.pts, edge.nrm);
  const starts: Affine[] = [];
  await globalMatch(p.pts, p.nrm, target, {
    scanOcclusal: axis,
    occlusalConfident: false,
    scanCenter: middle(p.pts, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
    targetOcclusal: up.map((v) => -v) as Vec3,
    allowFlip: false,
    onCandidate: (T) => starts.push(T),
    onProgress: (f) => onProgress(0.08 + 0.72 * f),
  });
  const few = some(p, 700), many = some(p, 4000);
  const fits: GumFit[] = [];
  for (const [i, T0] of starts.entries()) {
    const T = refineOnGum(vol, few, T0, g, [4, 4, 3, 3, 2.5, 2, 2, 1.5, 1.5, 1.5]);
    fits.push(gumFit(vol, few, T, g));
    onProgress(0.8 + (0.15 * (i + 1)) / starts.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  fits.sort((a, b) => b.score - a.score);
  if (!fits.length) return null;
  const best = gumFit(vol, many, refineOnGum(vol, many, fits[0].T, g, FINE), g);
  const next = fits.find((f) => apart(f.T, best.T, p.pts) > 2) ?? null;
  onProgress(1);
  return { fit: best, next, sure: isGoodGum(best) && (!next || best.score > 1.3 * next.score) };
}

// ---- the denture on the gums ----------------------------------------------------------------

export interface DentureFit {
  /** denture file -> gum scan file */
  T: Affine;
  /** share of the gum scan (away from its border) with the denture's fitting surface on it (0.5 mm) */
  within05: number;
  mean: number;
  sure: boolean;
}

/**
 * Lays a denture on the scan of the gums by its fitting surface: the gum's shape seen from the other
 * side, so with its directions turned round. The teeth and the polished side face the other way and
 * take no part.
 */
export async function alignDenture(gum: Surface, denture: Surface, onProgress: (f: number) => void = () => {}): Promise<DentureFit | null> {
  const src = innerPoints(gum.pos, gum.idx, gum.nrm, 1.5, 0.7);
  const den = thinPoints(denture.pos, denture.nrm, 0.45);
  if (src.pts.length < 900 || den.pts.length < 3000) return null;
  const back = den.nrm.map((v) => -v);
  const target = new Target(den.pts, back);
  const { axis } = scanOcclusalAxis(src.pts, src.nrm);
  // a denture is flat along its height; which way is up is tried both ways
  const { flat } = scanOcclusalAxis(den.pts, den.nrm);
  const starts: Affine[] = [];
  // (the search on fewer points: the shape is told by the whole)
  const rough = thinPoints(den.pts, back, 1);
  await globalMatch(src.pts, src.nrm, new Target(rough.pts, rough.nrm), {
    scanOcclusal: axis,
    occlusalConfident: false,
    scanCenter: middle(src.pts, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
    targetOcclusal: flat,
    allowFlip: true,
    onCandidate: (T) => starts.push(T),
    onProgress: (f) => onProgress(0.85 * f),
  });
  const few = some(src, 900), many = some(src, 5000);
  let best: { T: Affine; within05: number; mean: number } | null = null, next = 0;
  for (const T0 of starts) {
    const T = icp(few.pts, few.nrm, T0, target, { signed: true, coarseIterations: 25, gate0: 4, iterations: 20, gate1: 1.2 });
    const f = onSide(few, T, target);
    if (!best || f.within05 > best.within05) {
      if (best && apart(best.T, T, few.pts) > 2) next = best.within05;
      best = { T, ...f };
    } else if (apart(best.T, T, few.pts) > 2) next = Math.max(next, f.within05);
    await new Promise((r) => setTimeout(r, 0));
  }
  if (!best) return null;
  const T = icp(many.pts, many.nrm, best.T, target, { signed: true, coarseIterations: 0, iterations: 40, gate1: 0.7 });
  const f = onSide(many, T, target);
  onProgress(1);
  return { T: invert(T), ...f, sure: f.within05 > 0.4 && f.within05 > 1.3 * next };
}

/** How many points lie on the target's surface facing the same way. */
function onSide(p: Points, T: Affine, target: Target): { within05: number; mean: number } {
  const q = [0, 0, 0];
  let near = 0, n = 0, sum = 0;
  const N = p.pts.length / 3;
  for (let i = 0; i < p.pts.length; i += 3) {
    apply(T, p.pts[i], p.pts[i + 1], p.pts[i + 2], q);
    const j = target.tree.nearest(q[0], q[1], q[2], 9) * 3;
    if (j < 0) continue;
    const m = rotV(T, [p.nrm[i], p.nrm[i + 1], p.nrm[i + 2]]);
    const t = target.nrm, P = target.pts;
    if (m[0] * t[j] + m[1] * t[j + 1] + m[2] * t[j + 2] < 0.5) continue;
    const d = Math.abs((q[0] - P[j]) * t[j] + (q[1] - P[j + 1]) * t[j + 1] + (q[2] - P[j + 2]) * t[j + 2]);
    n++;
    sum += d;
    if (d <= 0.5) near++;
  }
  return { within05: near / Math.max(1, N), mean: n ? sum / n : Infinity };
}

// ---- the denture straight on the CBCT ----------------------------------------------------------

/** A triangle belongs to the side it faces this much (cosine) … the inside of the flanges included. */
const FACES = 0.15;

/**
 * The two sides of a denture (seen along its height), each turned inside out: the gums as its fitting
 * surface shows them – and, on the other side, what the teeth would make of them. `axis`: the way the
 * side faces.
 */
export function dentureSides(den: Surface): (Surface & { axis: Vec3 })[] {
  const thin = thinPoints(den.pos, den.nrm, 0.8);
  if (thin.pts.length < 900) return [];
  const { flat } = scanOcclusalAxis(thin.pts, thin.nrm);
  const { pos, idx, nrm } = den;
  const id = samePlace(pos);
  return [1, -1].map((dir) => {
    const axis = flat.map((v) => v * dir) as Vec3;
    const tri: number[] = [];
    for (let t = 0; t < idx.length; t += 3) {
      let f = 0;
      for (let k = 0; k < 3; k++) f += nrm[idx[t + k] * 3] * axis[0] + nrm[idx[t + k] * 3 + 1] * axis[1] + nrm[idx[t + k] * 3 + 2] * axis[2];
      if (f > 3 * FACES) tri.push(t);
    }
    // the largest piece in one: not the undercuts between the teeth
    const up = new Map<number, number>();
    const root = (v: number): number => {
      let r = v;
      while (up.get(r) !== undefined && up.get(r) !== r) r = up.get(r)!;
      while (up.get(v) !== undefined && v !== r) [v] = [up.get(v)!, up.set(v, r)];
      return r;
    };
    for (const t of tri) {
      const a = root(id[idx[t]]);
      for (const v of [idx[t + 1], idx[t + 2]]) up.set(root(id[v]), a);
    }
    const size = new Map<number, number>();
    for (const t of tri) size.set(root(id[idx[t]]), (size.get(root(id[idx[t]])) ?? 0) + 1);
    const main = [...size].reduce((a, b) => (b[1] > a[1] ? b : a), [-1, 0])[0];
    const keep = tri.filter((t) => root(id[idx[t]]) === main);
    // (turned inside out; only the points it uses)
    const at = new Map<number, number>();
    const out: number[] = [];
    const I = new Uint32Array(keep.length * 3);
    keep.forEach((t, n) =>
      [0, 2, 1].forEach((k, o) => {
        const v = id[idx[t + k]];
        let q = at.get(v);
        if (q === undefined) at.set(v, (q = at.size)), out.push(v);
        I[n * 3 + o] = q;
      }),
    );
    const P = new Float32Array(out.length * 3), N = new Float32Array(out.length * 3);
    out.forEach((v, n) => {
      for (let k = 0; k < 3; k++) (P[n * 3 + k] = pos[v * 3 + k]), (N[n * 3 + k] = -nrm[v * 3 + k]);
    });
    return { pos: P, idx: I, nrm: N, axis };
  });
}

/**
 * Finds a denture in the CBCT without a scan of the gums: its fitting surface has their shape. Which of
 * its sides that is, the CBCT tells: only one of them lies on the edge between gum and air.
 */
export async function alignDentureOnCbct(vol: Volume, up: Vec3, den: Surface, onProgress: (f: number) => void = () => {}): Promise<GumResult | null> {
  const found: GumResult[] = [];
  for (const [i, side] of dentureSides(den).entries()) {
    const r = await alignGum(vol, up, side, (f) => onProgress((i + f) / 2));
    if (r) found.push(r);
  }
  found.sort((a, b) => b.fit.score - a.fit.score);
  const [best, other] = found;
  if (!best) return null;
  return { ...best, sure: best.sure && (!other || best.fit.score > 1.3 * other.fit.score) };
}

/** Fine-tunes a denture on the CBCT from where it is, by the side that faces the head. */
export function tuneDenture(vol: Volume, up: Vec3, den: Surface, T: Affine): (GumFit & { sure: boolean }) | null {
  const side = dentureSides(den).find((s) => {
    const a = rotV(T, s.axis);
    return a[0] * up[0] + a[1] * up[1] + a[2] * up[2] > 0;
  });
  return side ? tuneGum(vol, side, T) : null;
}
