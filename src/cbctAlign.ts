// Aligning two CBCTs of the same patient (a follow-up on the open one) on one jaw. Between two scans the
// mouth is open by a different amount and the head sits differently, so only one of the jaws can match
// everywhere: the user says which (maxilla or mandible), and only what lies in that jaw counts.
//
// Both scans are reduced to a "how much like bone" field (0 = soft tissue, 1 = bone) on a pyramid of
// grids. Nothing is taken from the scanners' grey scales – the two scans may come from different
// machines, and few CBCTs are in Hounsfield units: soft tissue and bone are told apart in each scan by
// its own picture (greysOf). What would mislead is left out of both: where a scan holds no picture
// (noise outside the reconstructed field, a blank end slice – noPicture) and metal with what lies right
// next to it (markMetal), which streaks, outshines the bone and differs from scan to scan.
//
// The place is found by trying all shifts and a range of head positions on the coarsest grid
// (correlation). All of the places found there are pulled in on the next grid, and those that still
// differ on the one after – only there does the right one stand out. It is then pulled in on the finest
// grid (Gauss–Newton on the grey values themselves, so far below a voxel) – with weights that leave
// out what does not fit: a lesion that grew or healed, new restorations, the other jaw.
//
// No page access: runs in a worker and in tests.

import type { Vec3 } from './math';
import { Affine, axisAngle, compose, fromRot, invert } from './affine';
import { solve6 } from './register';

export type Jaw = 'upper' | 'lower';

/** Values on a regular grid: world = origin + index × step (mm). */
export interface Grid {
  nx: number;
  ny: number;
  nz: number;
  step: Vec3;
  origin: Vec3;
  data: Float32Array | Int16Array;
  /**
   * what does not count, per voxel: 1 where the scan holds no picture (noise outside the reconstructed
   * field, a blank end slice), 2 where there is metal (markMetal)
   */
  bad?: Uint8Array;
}

/** Where the jaw is in the reference scan (1 = counts, 0 = does not), on a coarse grid. */
export interface Region {
  nx: number;
  ny: number;
  nz: number;
  step: number;
  data: Uint8Array;
}

export interface CbctAlignInput {
  /** the reference scan (the plan's) and the one to align, reduced to about FINE mm */
  base: Grid;
  other: Grid;
  /** grey values of soft tissue and of bone in each */
  baseGrey: Greys;
  otherGrey: Greys;
  region: Region;
  /** fine-tune from here instead of searching (a position set by hand) */
  start?: Affine;
  /** which points are drawn (tests: the result must not hang on the draw) */
  seed?: number;
}

export interface Greys {
  soft: number;
  bone: number;
}

export interface CbctFit {
  /** the other scan -> the reference (world mm) */
  T: Affine;
  /** share of the jaw's bone surface (0…1) that lies within half a mm of the reference's, and its median distance (mm) */
  within05: number;
  median: number;
  /** how many surface points were compared (few: the scans hardly overlap there) */
  points: number;
  /** share of the jaw's surface that lies inside the other scan at all */
  overlap: number;
  /** grey value in the other scan = gain × grey value in the reference + offset */
  gain: number;
  offset: number;
}

/** The finest grid the alignment works on (mm); its result is far finer than its step. */
export const FINE = 0.55;

/** The volume averaged over blocks to about `target` mm. */
export function reduce(v: { nx: number; ny: number; nz: number; spacing: Vec3; data: Int16Array }, target = FINE): Grid {
  const f = v.spacing.map((s) => Math.max(1, Math.round(target / s)));
  const nx = Math.floor(v.nx / f[0]), ny = Math.floor(v.ny / f[1]), nz = Math.floor(v.nz / f[2]);
  const out = new Int16Array(nx * ny * nz);
  const row = new Float64Array(nx);
  const n = f[0] * f[1] * f[2];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      row.fill(0);
      for (let c = 0; c < f[2]; c++)
        for (let b = 0; b < f[1]; b++) {
          let o = v.nx * (j * f[1] + b + v.ny * (k * f[2] + c));
          for (let i = 0; i < nx; i++) for (let a = 0; a < f[0]; a++) row[i] += v.data[o++];
        }
      const o = nx * (j + ny * k);
      for (let i = 0; i < nx; i++) out[o + i] = Math.round(row[i] / n);
    }
  const bad = noPicture(v, f, nx, ny, nz);
  return {
    nx, ny, nz, data: out, ...(bad ? { bad } : {}),
    step: v.spacing.map((s, a) => s * f[a]) as Vec3,
    origin: v.spacing.map((s, a) => (s * (f[a] - 1)) / 2) as Vec3,
  };
}

/**
 * Where a scan holds no picture, per block of the reduced grid (null: it does everywhere). Some machines
 * fill what lies outside the reconstructed field with noise from the darkest to the brightest value (a
 * ring around the lowest slices, for one), and some write a blank first or last slice. Left in, that
 * passes for bone and metal: the grey values come out wrong and so does everything found from them.
 *
 * Noise jumps up and down from one voxel to the next – anatomy, however sharp, does that along a surface
 * at most, never throughout a block's whole surroundings.
 */
function noPicture(v: { nx: number; ny: number; nz: number; data: Int16Array }, f: number[], nx: number, ny: number, nz: number): Uint8Array | null {
  const d = v.data, X = v.nx, XY = v.nx * v.ny;
  // the scan's span of grey values
  const hist = new Uint32Array(65536);
  const st = Math.max(1, Math.floor(d.length / 2_000_000));
  let n = 0;
  for (let i = 0; i < d.length; i += st) hist[d[i] + 32768]++, n++;
  const at = (q: number) => {
    let acc = 0;
    for (let b = 0; b < 65536; b++) if ((acc += hist[b]) >= q * n) return b - 32768;
    return 32767;
  };
  const span = Math.max(1, at(0.995) - at(0.005));
  const N = nx * ny * nz;
  const bad = new Uint8Array(N);
  let any = false;
  // 1. noise: per block, the mean jump back and forth (second difference along a row) is large and the
  // values span much of the scan's whole range (a scan that is merely grainy stays near its tissue's grey)
  if (v.nx >= 3) {
    const rough = new Uint8Array(N);
    const lim = 0.12 * span, wide = 0.45 * span;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          let sum = 0, m = 0, lo = Infinity, hi = -Infinity;
          // (every other row of the block is plenty)
          for (let c = 0; c < f[2]; c += 2)
            for (let b = 0; b < f[1]; b += 2) {
              const o = X * (j * f[1] + b) + XY * (k * f[2] + c);
              const x0 = Math.max(1, i * f[0] - 1), x1 = Math.min(X - 2, i * f[0] + f[0]);
              for (let x = x0; x <= x1; x++) {
                const a = d[o + x];
                sum += Math.abs(d[o + x - 1] - 2 * a + d[o + x + 1]), m++;
                if (a < lo) lo = a;
                if (a > hi) hi = a;
              }
            }
          if (m && sum > lim * m && hi - lo > wide) rough[i + nx * (j + ny * k)] = 1;
        }
    // … where more than half of the blocks around (two to each side) are like that
    const count = boxSum(rough, nx, ny, nz, 2);
    const near = new Uint8Array(N);
    let found = 0;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const o = i + nx * (j + ny * k);
          const w = (Math.min(nx - 1, i + 2) - Math.max(0, i - 2) + 1) * (Math.min(ny - 1, j + 2) - Math.max(0, j - 2) + 1) * (Math.min(nz - 1, k + 2) - Math.max(0, k - 2) + 1);
          if (count[o] > 0.5 * w) near[o] = 1;
        }
    // What lies outside the reconstructed field reaches the edge of the scan. (Right around metal the
    // picture can be as rough – that is inside, and left out with the metal.)
    const out = new Uint8Array(N);
    const stack: number[] = [];
    const take = (o: number) => {
      if (near[o] && !out[o]) (out[o] = 1), stack.push(o);
    };
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) if (!i || !j || !k || i === nx - 1 || j === ny - 1 || k === nz - 1) take(i + nx * (j + ny * k));
    found = stack.length;
    while (stack.length) {
      const o = stack.pop()!;
      const k = Math.floor(o / (nx * ny)), j = Math.floor((o - k * nx * ny) / nx), i = o - nx * (j + ny * k);
      const before = stack.length;
      if (i) take(o - 1);
      if (i < nx - 1) take(o + 1);
      if (j) take(o - nx);
      if (j < ny - 1) take(o + nx);
      if (k) take(o - nx * ny);
      if (k < nz - 1) take(o + nx * ny);
      found += stack.length - before;
    }
    // (a speck is not a field of noise; the edge of one is noise too)
    if (found > 200) {
      const grown = boxSum(out, nx, ny, nz, 2);
      for (let o = 0; o < N; o++) if (grown[o]) bad[o] = 1;
      any = true;
    }
  }
  // 2. an end slice unlike the one next to it, far more than that one is unlike the next
  if (v.nz >= 6) {
    const unlike = (a: number, b: number) => {
      let s = 0, m = 0;
      for (let o = 0; o < XY; o += 7) (s += Math.abs(d[a * XY + o] - d[b * XY + o])), m++;
      return s / m;
    };
    for (const [e, dir] of [[0, 1], [v.nz - 1, -1]] as const) {
      if (!(unlike(e, e + dir) > Math.max(0.04 * span, 4 * unlike(e + dir, e + 2 * dir)))) continue;
      const k = e ? nz - 1 : 0;
      // (slices beyond the last whole block are not in the grid)
      if (e && Math.floor(e / f[2]) > nz - 1) continue;
      bad.fill(1, k * nx * ny, (k + 1) * nx * ny);
      any = true;
    }
  }
  return any ? bad : null;
}

/** Sum over the box of `r` cells to each side (clipped at the borders), one axis after the other. */
function boxSum(src: Uint8Array, nx: number, ny: number, nz: number, r: number): Uint16Array {
  let a = Uint16Array.from(src), b = new Uint16Array(a.length);
  const pass = (n: number, stride: number, lines: (cb: (o: number) => void) => void) => {
    lines((o) => {
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let t = Math.max(0, i - r); t <= Math.min(n - 1, i + r); t++) s += a[o + t * stride];
        b[o + i * stride] = s;
      }
    });
    [a, b] = [b, a];
  };
  pass(nx, 1, (cb) => { for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) cb(nx * (j + ny * k)); });
  pass(ny, nx, (cb) => { for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) cb(i + nx * ny * k); });
  pass(nz, nx * ny, (cb) => { for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) cb(i + nx * j); });
  return a;
}

/**
 * Typical grey values of soft tissue and of bone, from the picture itself – whatever the machine's scale
 * (few CBCTs are in Hounsfield units) and however much metal there is. Soft tissue is the fullest grey
 * value above the air. Bone is told by its edge: the grey values where the picture is steep, above the
 * soft tissue – by area nearly all of that is the bone's surface, and the brightest (crowns, implants)
 * is left out. `bone` is set so that half-way from `soft` lies where bone begins.
 */
export function greysOf(g: Grid): Greys {
  const d = g.data, bad = g.bad, X = g.nx, XY = g.nx * g.ny;
  const hist = new Float64Array(65536);
  const bin = (v: number) => Math.max(0, Math.min(65535, Math.round(v) + 32768));
  let n = 0;
  const st = Math.max(1, Math.floor(d.length / 1_500_000));
  for (let i = 0; i < d.length; i += st) if (!bad || bad[i] !== 1) hist[bin(d[i])]++, n++;
  if (!n) return { soft: 0, bone: 1 };
  const at = (q: number) => {
    let acc = 0;
    for (let b = 0; b < 65536; b++) if ((acc += hist[b]) >= q * n) return b - 32768;
    return 32767;
  };
  const lo = at(0.005), hi = at(0.99), span = Math.max(1, hi - lo);
  const w = Math.max(1, Math.round(span / 200)), h = Math.max(1, w >> 1);
  const around = (c: number) => {
    let s = 0;
    for (let b = c - w; b <= c + w; b++) s += hist[bin(b)];
    return s;
  };
  let soft = Math.ceil(lo + 0.12 * span), top = -1;
  for (let c = soft; c <= hi; c += h) {
    const s = around(c);
    if (s > top) (top = s), (soft = c);
  }
  // how wide the soft tissue's grey values spread (upper side, at half height)
  let up = soft;
  while (up < hi && around(up) > top / 2) up += h;
  const above = soft + 3 * Math.max(w, (up - soft) / 1.18);
  const vals: number[] = [], steep: number[] = [];
  const s2 = Math.max(1, Math.round(Math.cbrt(d.length / 1_000_000)));
  for (let k = 1; k < g.nz - 1; k += s2)
    for (let j = 1; j < g.ny - 1; j += s2)
      for (let i = 1; i < g.nx - 1; i += s2) {
        const o = i + X * j + XY * k, v = d[o];
        if (!(v > above)) continue;
        if (bad && (bad[o] || bad[o - 1] || bad[o + 1] || bad[o - X] || bad[o + X] || bad[o - XY] || bad[o + XY])) continue;
        vals.push(v);
        steep.push(Math.hypot(d[o + 1] - d[o - 1], d[o + X] - d[o - X], d[o + XY] - d[o - XY]));
      }
  if (vals.length < 50) return { soft, bone: Math.max(soft + 1, above + (above - soft)) };
  const order = Uint32Array.from(vals, (_, i) => i).sort((p, q) => vals[p] - vals[q]);
  /** the middle grey value by steepness, of those below `lim`, none counting more than `cap` */
  const middle = (lim: number, cap: number) => {
    let total = 0;
    for (const i of order) if (vals[i] < lim) total += Math.min(cap, steep[i]);
    let acc = 0;
    for (const i of order) if (vals[i] < lim && (acc += Math.min(cap, steep[i])) >= total / 2) return vals[i];
    return above;
  };
  let edge = middle(Infinity, Infinity);
  // (without what is far brighter than bone, and no edge counting for more than bone's own)
  for (let it = 0; it < 4; it++) edge = middle(soft + 3.2 * (edge - soft), 2 * (edge - soft));
  // (those values lie on the bone's side of its edge: the edge itself is a fifth lower)
  return { soft, bone: Math.max(soft + 1, soft + 1.6 * (edge - soft)) };
}

/**
 * Mark the voxels of a reduced scan that hold metal (a crown, an implant, a filling), going by the scan
 * itself – averaged over a block, a little metal no longer shows. Returns the grey value from which it
 * is metal, or null when the scan shows none.
 */
export function markMetal(v: { nx: number; ny: number; nz: number; spacing: Vec3; data: Int16Array }, g: Grid, grey: Greys): number | null {
  const f = [0, 1, 2].map((a) => Math.max(1, Math.round(g.step[a] / v.spacing[a])));
  const d = v.data, X = v.nx, XY = v.nx * v.ny, bad = g.bad;
  const block = (i: number) => {
    const z = Math.floor(i / XY), y = Math.floor((i - z * XY) / X), x = i - z * XY - y * X;
    const a = Math.floor(x / f[0]), b = Math.floor(y / f[1]), c = Math.floor(z / f[2]);
    return a < g.nx && b < g.ny && c < g.nz ? a + g.nx * (b + g.ny * c) : -1;
  };
  const hist = new Float64Array(65536);
  let n = 0;
  const st = Math.max(1, Math.floor(d.length / 3_000_000)) | 1;
  for (let i = 0; i < d.length; i += st) {
    if (bad) {
      const o = block(i);
      if (o < 0 || bad[o] === 1) continue;
    }
    hist[d[i] + 32768]++, n++;
  }
  const level = metalOf(hist, n, grey.soft, grey.bone);
  if (level === null) return null;
  const mark = g.bad ?? new Uint8Array(g.nx * g.ny * g.nz);
  let any = false;
  for (let k = 0; k < g.nz; k++)
    for (let j = 0; j < g.ny; j++)
      for (let c = 0; c < f[2]; c++)
        for (let b = 0; b < f[1]; b++) {
          let o = X * (j * f[1] + b) + XY * (k * f[2] + c);
          const q = g.nx * (j + g.ny * k);
          for (let i = 0; i < g.nx; i++)
            for (let a = 0; a < f[0]; a++) if (d[o++] > level && !mark[q + i]) (mark[q + i] = 2), (any = true);
        }
  if (any) g.bad = mark;
  return level;
}

/**
 * The grey value from which a scan shows metal, or null. Metal lies at the top of the scale, apart from
 * everything else: where the machine's scale ends it piles up (few scales reach as far as metal), and on
 * one that does reach it lies several times further from soft tissue than bone. Enamel does neither.
 */
function metalOf(hist: Float64Array, n: number, soft: number, bone: number): number | null {
  let top = 65535;
  while (top > 0 && !hist[top]) top--;
  top -= 32768;
  const far = soft + 4 * (bone - soft);
  const BANDS = 48, w = (top - soft) / BANDS;
  if (!(w >= 1)) return null;
  const c = new Float64Array(BANDS);
  for (let v = Math.ceil(soft); v <= top; v++) c[Math.min(BANDS - 1, Math.floor((v - soft) / w))] += hist[v + 32768];
  // the pile: the fullest band well above bone, and the emptiest one between bone and it
  const from = Math.min(BANDS - 2, Math.ceil((1.3 * (bone - soft)) / w));
  let peak = BANDS - 1;
  for (let b = BANDS - 1; b > from; b--) if (c[b] > c[peak]) peak = b;
  let low = from;
  for (let b = from; b < peak; b++) if (c[b] < c[low]) low = b;
  let pile = 0;
  for (let b = low + 1; b < BANDS; b++) pile += c[b];
  if (peak > low && c[peak] >= 2.5 * c[low] && pile >= Math.max(30, 2e-5 * n)) {
    let b = low + 1;
    while (b < peak && c[b] <= 1.5 * c[low]) b++;
    return Math.min(far, soft + b * w);
  }
  return far < top ? far : null;
}

// ---- grids ---------------------------------------------------------------------------------------

/** Most a voxel counts: beyond this it is enamel or metal (which differ between scanners and streak). */
const TOP = 1.6;

/** Grey values as "how much like bone". */
function boneField(g: Grid, w: Greys): Grid {
  const k = 1 / (w.bone - w.soft);
  const n = g.data.length, X = g.nx, XY = g.nx * g.ny;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(TOP, (g.data[i] - w.soft) * k));
  if (g.bad) {
    const bad = g.bad;
    for (let i = 0; i < n; i++) {
      if (!bad[i]) continue;
      // (no picture: not a number – whatever touches it is left out)
      out[i] = NaN;
      if (bad[i] !== 2) continue;
      // Metal streaks, differs from one scan to the next (new restorations) and outshines everything
      // else: it and what lies right next to it (two voxels) are left out. On the coarse grids that
      // takes the whole row of restored teeth with it – what is left is bone, which is what should match.
      const z = Math.floor(i / XY), y = Math.floor((i - z * XY) / X), x = i - z * XY - y * X;
      for (let c = Math.max(0, z - 2); c <= Math.min(g.nz - 1, z + 2); c++)
        for (let b = Math.max(0, y - 2); b <= Math.min(g.ny - 1, y + 2); b++)
          for (let a = Math.max(0, x - 2); a <= Math.min(X - 1, x + 2); a++) out[a + X * b + XY * c] = NaN;
    }
  }
  return { ...g, data: out, bad: undefined };
}

/** Half the resolution (blocks of two averaged). */
function halve(g: Grid): Grid {
  const nx = g.nx >> 1, ny = g.ny >> 1, nz = g.nz >> 1;
  const out = new Float32Array(nx * ny * nz);
  const d = g.data, X = g.nx, XY = g.nx * g.ny;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const o = 2 * i + X * 2 * j + XY * 2 * k;
        out[i + nx * (j + ny * k)] = (d[o] + d[o + 1] + d[o + X] + d[o + X + 1] + d[o + XY] + d[o + XY + 1] + d[o + XY + X] + d[o + XY + X + 1]) / 8;
      }
  return { nx, ny, nz, data: out, step: g.step.map((s) => s * 2) as Vec3, origin: g.origin.map((o, a) => o + g.step[a] / 2) as Vec3 };
}

/** Trilinear value at a world point; NaN outside. With `grad`: the slope there too (per mm). */
function valueAt(g: Grid, x: number, y: number, z: number, grad?: Float64Array): number {
  x = (x - g.origin[0]) / g.step[0];
  y = (y - g.origin[1]) / g.step[1];
  z = (z - g.origin[2]) / g.step[2];
  if (!(x >= 0 && y >= 0 && z >= 0 && x <= g.nx - 1 && y <= g.ny - 1 && z <= g.nz - 1)) return NaN;
  const i = Math.min(g.nx - 2, x | 0), j = Math.min(g.ny - 2, y | 0), k = Math.min(g.nz - 2, z | 0);
  const fx = x - i, fy = y - j, fz = z - k;
  const d = g.data, X = g.nx, XY = g.nx * g.ny, o = i + X * j + XY * k;
  const a = d[o], b = d[o + 1], c = d[o + X], e = d[o + X + 1];
  const A = d[o + XY], B = d[o + XY + 1], C = d[o + XY + X], E = d[o + XY + X + 1];
  const v00 = a + (b - a) * fx, v10 = c + (e - c) * fx, v01 = A + (B - A) * fx, v11 = C + (E - C) * fx;
  const v0 = v00 + (v10 - v00) * fy, v1 = v01 + (v11 - v01) * fy;
  if (grad) {
    grad[0] = (((b - a) * (1 - fy) + (e - c) * fy) * (1 - fz) + ((B - A) * (1 - fy) + (E - C) * fy) * fz) / g.step[0];
    grad[1] = ((v10 - v00) * (1 - fz) + (v11 - v01) * fz) / g.step[1];
    grad[2] = (v1 - v0) / g.step[2];
  }
  return v0 + (v1 - v0) * fz;
}

/** Whether the scan holds no picture at a world point inside it. */
function hole(g: Grid, x: number, y: number, z: number): boolean {
  if (!g.bad) return false;
  const i = Math.round((x - g.origin[0]) / g.step[0]), j = Math.round((y - g.origin[1]) / g.step[1]), k = Math.round((z - g.origin[2]) / g.step[2]);
  return !!g.bad[Math.max(0, Math.min(g.nx - 1, i)) + g.nx * (Math.max(0, Math.min(g.ny - 1, j)) + g.ny * Math.max(0, Math.min(g.nz - 1, k)))];
}

/** The slope over a voxel to each side (smoother than the cell's own). */
function slopeAt(g: Grid, x: number, y: number, z: number, out: Float64Array): boolean {
  const [a, b, c] = g.step;
  out[0] = (valueAt(g, x + a, y, z) - valueAt(g, x - a, y, z)) / (2 * a);
  out[1] = (valueAt(g, x, y + b, z) - valueAt(g, x, y - b, z)) / (2 * b);
  out[2] = (valueAt(g, x, y, z + c) - valueAt(g, x, y, z - c)) / (2 * c);
  return Number.isFinite(out[0] + out[1] + out[2]);
}

function inRegion(r: Region, x: number, y: number, z: number): number {
  const i = Math.round(x / r.step), j = Math.round(y / r.step), k = Math.round(z / r.step);
  if (i < 0 || j < 0 || k < 0 || i >= r.nx || j >= r.ny || k >= r.nz) return 0;
  return r.data[i + r.nx * (j + r.ny * k)];
}

/** Repeatable random numbers (0…1). */
function random(seed = 7) {
  let s = seed;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Points: position and value, xyzv xyzv … */
type Points = Float32Array;

/** Up to `n` points where bone begins or ends (steep places say most about the position). */
function edgePoints(g: Grid, n: number, keep: (x: number, y: number, z: number) => boolean, rnd: () => number): Points {
  const X = g.nx, XY = g.nx * g.ny, d = g.data;
  const cand: number[] = [], w: number[] = [];
  // (large grids: every second voxel each way is plenty)
  const st = g.nx * g.ny * g.nz > 4_000_000 ? 2 : 1;
  for (let k = 1; k < g.nz - 1; k += st)
    for (let j = 1; j < g.ny - 1; j += st)
      for (let i = 1; i < g.nx - 1; i += st) {
        const o = i + X * j + XY * k;
        const m = Math.abs(d[o + 1] - d[o - 1]) + Math.abs(d[o + X] - d[o - X]) + Math.abs(d[o + XY] - d[o - XY]);
        if (!(m >= 0.5) || d[o] !== d[o]) continue;
        if (!keep(g.origin[0] + i * g.step[0], g.origin[1] + j * g.step[1], g.origin[2] + k * g.step[2])) continue;
        cand.push(o);
        w.push(Math.min(2, m));
      }
  let sum = 0;
  for (const x of w) sum += x;
  const out: number[] = [];
  for (let c = 0; c < cand.length; c++) {
    if (rnd() * sum > n * w[c]) continue;
    const o = cand[c], k = Math.floor(o / XY), j = Math.floor((o - k * XY) / X), i = o - k * XY - j * X;
    out.push(g.origin[0] + i * g.step[0], g.origin[1] + j * g.step[1], g.origin[2] + k * g.step[2], d[o]);
  }
  return Float32Array.from(out);
}

// ---- pulling in ------------------------------------------------------------------------------------

/** Weight of a point by where it lies in the reference scan (0 = does not count); null: all count. */
type Weight = ((x: number, y: number, z: number) => number) | null;

/**
 * Pull a position in on the values: dst(T·p) ≈ gain · value(p) + offset for the points, with weights
 * that drop what does not fit (Tukey).
 */
function pullIn(pts: Points, dst: Grid, T0: Affine, weight: Weight, iterations: number): Affine {
  let T = T0;
  const n = pts.length / 4;
  const q = new Float64Array(n * 3), r = new Float64Array(n), G = new Float64Array(n * 3), v = new Float64Array(n);
  const g = new Float64Array(3);
  let gain = 1, off = 0;
  let last = Infinity;
  for (let it = 0; it < iterations; it++) {
    let m = 0;
    const cen = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const a = pts[i * 4], b = pts[i * 4 + 1], c = pts[i * 4 + 2];
      const x = T[0] * a + T[1] * b + T[2] * c + T[3], y = T[4] * a + T[5] * b + T[6] * c + T[7], z = T[8] * a + T[9] * b + T[10] * c + T[11];
      if (weight && !weight(x, y, z)) continue;
      const w = valueAt(dst, x, y, z);
      if (Number.isNaN(w) || !slopeAt(dst, x, y, z, g)) continue;
      q[m * 3] = x, q[m * 3 + 1] = y, q[m * 3 + 2] = z;
      G[m * 3] = g[0], G[m * 3 + 1] = g[1], G[m * 3 + 2] = g[2];
      r[m] = w;
      v[m] = pts[i * 4 + 3];
      cen[0] += x, cen[1] += y, cen[2] += z;
      m++;
    }
    if (m < 60) return T;
    for (let a = 0; a < 3; a++) cen[a] /= m;
    // the residuals' spread
    const abs = new Float64Array(m);
    for (let i = 0; i < m; i++) abs[i] = Math.abs(r[i] - gain * v[i] - off);
    const sorted = abs.slice().sort();
    const cut = 4.685 * Math.max(0.03, 1.4826 * sorted[m >> 1]);
    // gain and offset, then the movement
    let sw = 0, sv = 0, sr = 0, svv = 0, svr = 0, cost = 0;
    const W = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const u = abs[i] / cut;
      const w = u >= 1 ? 0 : (1 - u * u) ** 2;
      W[i] = w;
      sw += w, sv += w * v[i], sr += w * r[i], svv += w * v[i] * v[i], svr += w * v[i] * r[i];
      cost += Math.min(1, u) ** 2;
    }
    const den = sw * svv - sv * sv;
    if (den > 1e-9) {
      gain = Math.max(0.5, Math.min(2, (sw * svr - sv * sr) / den));
      off = (sr - gain * sv) / sw;
    }
    const A = new Float64Array(36), B = new Float64Array(6), J = new Float64Array(6);
    for (let i = 0; i < m; i++) {
      const w = W[i];
      if (!w) continue;
      const x = q[i * 3] - cen[0], y = q[i * 3 + 1] - cen[1], z = q[i * 3 + 2] - cen[2];
      const a = G[i * 3], b = G[i * 3 + 1], c = G[i * 3 + 2];
      J[0] = y * c - z * b, J[1] = z * a - x * c, J[2] = x * b - y * a, J[3] = a, J[4] = b, J[5] = c;
      const e = gain * v[i] + off - r[i];
      for (let s = 0; s < 6; s++) {
        const k = w * J[s];
        B[s] += k * e;
        for (let t = s; t < 6; t++) A[s * 6 + t] += k * J[t];
      }
    }
    for (let s = 0; s < 6; s++) {
      for (let t = 0; t < s; t++) A[s * 6 + t] = A[t * 6 + s];
      A[s * 7] *= 1.0001;
    }
    const d = solve6(A, B);
    if (!d) return T;
    // (no leaps: a few voxels at most)
    const ang = Math.hypot(d[0], d[1], d[2]), mv = Math.hypot(d[3], d[4], d[5]);
    const lim = Math.min(1, (3 * dst.step[0]) / Math.max(1e-9, mv), 0.12 / Math.max(1e-9, ang));
    const R = ang > 1e-12 ? axisAngle([d[0] / ang, d[1] / ang, d[2] / ang], ang * lim) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    // about the points' middle
    const M = compose(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [cen[0] + d[3] * lim, cen[1] + d[4] * lim, cen[2] + d[5] * lim]), compose(fromRot(R), fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [-cen[0], -cen[1], -cen[2]])));
    T = compose(M, T);
    if (mv < 2e-4 && ang < 2e-6) break;
    if (it > 8 && Math.abs(last - cost / m) < 1e-7) break;
    last = cost / m;
  }
  return T;
}

/** Correlation of the points' values with the scan's at a position, less where few of them lie in it. */
function likeness(pts: Points, dst: Grid, T: Affine, weight: Weight): number {
  const n = pts.length / 4;
  let m = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i * 4], s = pts[i * 4 + 1], u = pts[i * 4 + 2];
    const x = T[0] * p + T[1] * s + T[2] * u + T[3], y = T[4] * p + T[5] * s + T[6] * u + T[7], z = T[8] * p + T[9] * s + T[10] * u + T[11];
    if (weight && !weight(x, y, z)) continue;
    const w = valueAt(dst, x, y, z);
    if (Number.isNaN(w)) continue;
    const v = pts[i * 4 + 3];
    m++, a += v, b += w, aa += v * v, bb += w * w, ab += v * w;
  }
  return m < 40 ? -1 : correlation(m, a, b, aa, bb, ab) * covered(m / n, weight);
}
const correlation = (n: number, a: number, b: number, aa: number, bb: number, ab: number) => {
  const d = (n * aa - a * a) * (n * bb - b * b);
  return d > 1e-9 ? (n * ab - a * b) / Math.sqrt(d) : -1;
};
const covered = (f: number, weight: Weight) => Math.sqrt(Math.min(1, f / (weight ? 0.3 : 0.6)));

// ---- the search ----------------------------------------------------------------------------------

/** Head positions tried: nodding most (it differs most between scans), then turning and tilting (degrees). */
const NOD = [-30, -20, -10, 0, 10, 20, 30], TURN = [-15, 0, 15], TILT = [-12, 0, 12];

/** How many places are kept per head position. */
const KEEP = 8;

/** All places on the coarsest grid: the best, no two next to each other. */
function search(pts: Points, dst: Grid, weight: Weight, onProgress: (f: number) => void): Affine[] {
  const n = pts.length / 4;
  const c = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) c[a] += pts[i * 4 + a] / n;
  const [sx, sy, sz] = dst.step;
  const found: { s: number; T: Affine; at: Vec3; r: number }[] = [];
  const rad = Math.PI / 180;
  const D = dst.data, X = dst.nx, XY = dst.nx * dst.ny;
  const ix = new Int32Array(n), iy = new Int32Array(n), iz = new Int32Array(n), v = new Float32Array(n);
  for (let i = 0; i < n; i++) v[i] = pts[i * 4 + 3];
  // (with a region: where it is in the reference, on this grid; and never where there is no picture)
  let mask: Uint8Array | null = null;
  if (weight || D.some((x) => x !== x)) {
    mask = new Uint8Array(D.length);
    for (let k = 0; k < dst.nz; k++)
      for (let j = 0; j < dst.ny; j++)
        for (let i = 0; i < X; i++) {
          const o = i + X * j + XY * k;
          mask[o] = D[o] === D[o] && (!weight || weight(dst.origin[0] + i * sx, dst.origin[1] + j * sy, dst.origin[2] + k * sz)) ? 1 : 0;
        }
  }
  let r = 0;
  const total = NOD.length * TURN.length * TILT.length;
  for (const nod of NOD)
    for (const turn of TURN)
      for (const tilt of TILT) {
        const R = compose(compose(fromRot(axisAngle([0, 0, 1], turn * rad)), fromRot(axisAngle([0, 1, 0], tilt * rad))), fromRot(axisAngle([1, 0, 0], nod * rad)));
        for (let i = 0; i < n; i++) {
          const x = pts[i * 4] - c[0], y = pts[i * 4 + 1] - c[1], z = pts[i * 4 + 2] - c[2];
          ix[i] = Math.round((R[0] * x + R[1] * y + R[2] * z) / sx);
          iy[i] = Math.round((R[4] * x + R[5] * y + R[6] * z) / sy);
          iz[i] = Math.round((R[8] * x + R[9] * y + R[10] * z) / sz);
        }
        const best: { s: number; at: Vec3 }[] = [];
        for (let k = 0; k < dst.nz; k++)
          for (let j = 0; j < dst.ny; j++)
            for (let i = 0; i < X; i++) {
              let m = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
              for (let p = 0; p < n; p++) {
                const x = ix[p] + i, y = iy[p] + j, z = iz[p] + k;
                if (x < 0 || y < 0 || z < 0 || x >= X || y >= dst.ny || z >= dst.nz) continue;
                const o = x + X * y + XY * z;
                if (mask && !mask[o]) continue;
                const w = D[o], u = v[p];
                m++, a += u, b += w, aa += u * u, bb += w * w, ab += u * w;
              }
              if (m < n * 0.2) continue;
              const s = correlation(m, a, b, aa, bb, ab) * covered(m / n, weight);
              if (s < 0.15 || (best.length >= KEEP && s <= best[KEEP - 1].s)) continue;
              const near = best.findIndex((q) => Math.abs(q.at[0] - i) <= 1 && Math.abs(q.at[1] - j) <= 1 && Math.abs(q.at[2] - k) <= 1);
              if (near >= 0) {
                if (best[near].s >= s) continue;
                best.splice(near, 1);
              }
              best.push({ s, at: [i, j, k] });
              best.sort((p, q) => q.s - p.s);
              if (best.length > KEEP) best.pop();
            }
        for (const b of best) {
          const t: Vec3 = [dst.origin[0] + b.at[0] * sx, dst.origin[1] + b.at[1] * sy, dst.origin[2] + b.at[2] * sz];
          found.push({ s: b.s, at: b.at, r, T: compose(fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], t), compose(R, fromRot([1, 0, 0, 0, 1, 0, 0, 0, 1], [-c[0], -c[1], -c[2]]))) });
        }
        onProgress(++r / total);
      }
  return found.sort((a, b) => b.s - a.s).map((f) => f.T);
}

/** The first `n` positions (best first) that are not nearly one already taken (2 mm, 4 degrees). */
function distinct<P extends { T: Affine }>(list: P[], n: number): P[] {
  const out: P[] = [];
  for (const x of list) {
    if (out.length >= n) break;
    const same = out.some((y) => {
      const a = x.T, b = y.T;
      if (Math.hypot(a[3] - b[3], a[7] - b[7], a[11] - b[11]) > 2) return false;
      const tr = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] + a[8] * b[8] + a[9] * b[9] + a[10] * b[10];
      return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) < (4 * Math.PI) / 180;
    });
    if (!same) out.push(x);
  }
  return out;
}

/** Where a surface lies in both scans: the share within half a mm, the median distance. */
function surfaceFit(base: Grid, other: Grid, region: Region, T: Affine, rnd: () => number): Pick<CbctFit, 'within05' | 'median' | 'points' | 'overlap'> {
  const back = invert(T);
  const pts = edgePoints(base, 12_000, (x, y, z) => inRegion(region, x, y, z) > 0, rnd);
  const g = new Float64Array(3);
  const at = (G: Grid, M: Affine | null, x: number, y: number, z: number) =>
    M ? valueAt(G, M[0] * x + M[1] * y + M[2] * z + M[3], M[4] * x + M[5] * y + M[6] * z + M[7], M[8] * x + M[9] * y + M[10] * z + M[11]) : valueAt(G, x, y, z);
  const LEVEL = 0.5, REACH = 2, H = 0.2;
  // where the values cross the bone's level along a line, nearest to `near`
  const crossing = (G: Grid, M: Affine | null, p: number[], reach: number): number => {
    let best = NaN;
    let prev = NaN;
    for (let s = -reach; s <= reach + 1e-9; s += H) {
      const v = at(G, M, p[0] + g[0] * s, p[1] + g[1] * s, p[2] + g[2] * s);
      if (prev < LEVEL && v >= LEVEL) {
        const c = s - H + (H * (LEVEL - prev)) / (v - prev);
        if (Number.isNaN(best) || Math.abs(c) < Math.abs(best)) best = c;
      }
      prev = v;
    }
    return best;
  };
  const d: number[] = [];
  let n = 0, inside = 0;
  for (let i = 0; i < pts.length; i += 4) {
    const p = [pts[i], pts[i + 1], pts[i + 2]];
    if (!slopeAt(base, p[0], p[1], p[2], g)) continue;
    const l = Math.hypot(g[0], g[1], g[2]);
    if (l < 0.15) continue;
    for (let a = 0; a < 3; a++) g[a] /= l;
    const s0 = crossing(base, null, p, 1);
    if (Number.isNaN(s0)) continue;
    n++;
    const q = [p[0] + g[0] * s0, p[1] + g[1] * s0, p[2] + g[2] * s0];
    if (Number.isNaN(at(other, back, q[0], q[1], q[2]))) continue;
    inside++;
    const s1 = crossing(other, back, q, REACH);
    d.push(Number.isNaN(s1) ? REACH : Math.abs(s1));
  }
  d.sort((a, b) => a - b);
  return { points: inside, overlap: n ? inside / n : 0, median: d.length ? d[d.length >> 1] : REACH, within05: d.length ? d.filter((x) => x <= 0.5).length / d.length : 0 };
}

/** Straight line other = gain × base + offset through the raw grey values of the jaw. */
function greyRelation(base: Grid, other: Grid, region: Region, T: Affine, w: { b: Greys; o: Greys }, rnd: () => number): { gain: number; offset: number } {
  const back = invert(T);
  const A: number[] = [], B: number[] = [];
  for (let t = 0; t < 400_000 && A.length < 20_000; t++) {
    const x = rnd() * base.nx * base.step[0], y = rnd() * base.ny * base.step[1], z = rnd() * base.nz * base.step[2];
    if (!inRegion(region, x, y, z)) continue;
    const a = valueAt(base, x, y, z);
    if (Number.isNaN(a) || a > w.b.bone + 1.5 * (w.b.bone - w.b.soft) || hole(base, x, y, z)) continue;
    const p = back[0] * x + back[1] * y + back[2] * z + back[3], q = back[4] * x + back[5] * y + back[6] * z + back[7], r = back[8] * x + back[9] * y + back[10] * z + back[11];
    const b = valueAt(other, p, q, r);
    if (Number.isNaN(b) || hole(other, p, q, r)) continue;
    A.push(a), B.push(b);
  }
  let gain = (w.o.bone - w.o.soft) / (w.b.bone - w.b.soft), offset = w.o.soft - gain * w.b.soft;
  if (A.length < 500) return { gain, offset };
  const lim = [0.45 * gain, 2.2 * gain];
  for (let it = 0; it < 12; it++) {
    const res = A.map((a, i) => Math.abs(B[i] - gain * a - offset));
    const cut = 3 * 1.4826 * Math.max(1, res.slice().sort((p, q) => p - q)[res.length >> 1]);
    let n = 0, sa = 0, sb = 0, saa = 0, sab = 0;
    for (let i = 0; i < A.length; i++) if (res[i] < cut) n++, (sa += A[i]), (sb += B[i]), (saa += A[i] * A[i]), (sab += A[i] * B[i]);
    const den = n * saa - sa * sa;
    if (den <= 0) break;
    gain = Math.max(lim[0], Math.min(lim[1], (n * sab - sa * sb) / den));
    offset = (sb - gain * sa) / n;
  }
  return { gain, offset };
}

/** The jaw's bone in the reference is there at all (else there is nothing to align on). */
export class NoJaw extends Error {}

/** Whether two scans' grey values are told apart differently (then both ways are tried). */
export const differ = (a: Greys, b: Greys) => {
  const w = b.bone - b.soft;
  return Math.abs(a.soft - b.soft) > 0.25 * w || Math.abs(a.bone - b.bone) > 0.25 * w;
};

/** Align the other scan on the jaw in `region`. */
export function alignCbct(o: CbctAlignInput, onProgress: (f: number) => void = () => {}): CbctFit {
  const rnd = random(o.seed);
  const pyramid = (g: Grid, w: Greys) => {
    const P = [boneField(g, w)];
    for (let l = 0; l < 3; l++) P.push(halve(P[l]));
    return P;
  };
  const B = pyramid(o.base, o.baseGrey);
  const isIn = (x: number, y: number, z: number) => inRegion(o.region, x, y, z) > 0;
  // the points come from the smaller scan (all of them then have a place in the larger one): the
  // reference's own points in the jaw – or the other scan's, of which those landing in the jaw count
  const size = (g: Grid) => g.nx * g.step[0] * g.ny * g.step[1] * g.nz * g.step[2];
  const fromBase = size(o.other) > 0.5 * size(o.base);
  const weight: Weight = fromBase ? null : (x, y, z) => inRegion(o.region, x, y, z);
  const pick = (S: Grid[], l: number, n: number) => edgePoints(S[l], n, fromBase ? isIn : () => true, rnd);
  /** (T here: the points' scan -> the other one) */
  const place = (O: Grid[], from: number, to: number): { T: Affine; s: number } | null => {
    const at = (f: number) => onProgress(from + (to - from) * f);
    const [src, dst] = fromBase ? [B, O] : [O, B];
    const mid = pick(src, 1, 6000);
    if (mid.length < 4 * 300) return null;
    if (o.start) {
      let T = pullIn(pick(src, 2, 3000), dst[2], fromBase ? invert(o.start) : o.start, weight, 12);
      T = pullIn(mid, dst[1], T, weight, 20);
      return { T, s: likeness(mid, dst[1], T, weight) };
    }
    // every place on the coarsest grid; each of the best pulled in on the next (what looks best on the
    // coarsest is often not it: metal streaks, another field of view); those that still differ on the
    // one after, where the right place stands out
    const starts = search(pick(src, 3, 420), dst[3], weight, (f) => at(0.6 * f));
    const few = pick(src, 2, 1500);
    const list = starts.map((s, i) => {
      const T = pullIn(few, dst[2], s, weight, 14);
      if (i % 10 === 0) at(0.6 + (0.3 * i) / starts.length);
      return { T, s: likeness(few, dst[2], T, weight) };
    });
    const best = distinct(list.sort((a, b) => b.s - a.s), 12).map((x, i, all) => {
      const T = pullIn(mid, dst[1], x.T, weight, 14);
      at(0.9 + (0.1 * (i + 1)) / all.length);
      return { T, s: likeness(mid, dst[1], T, weight) };
    });
    return best.sort((a, b) => b.s - a.s)[0] ?? null;
  };
  const grey = o.otherGrey;
  const found = place(pyramid(o.other, grey), 0, 0.85);
  if (!found) throw new NoJaw('Too little of this jaw is in both scans.');
  let { T } = found;
  const toBase = () => (fromBase ? invert(T) : T);
  // now that they lie on each other: bone in the other scan is what is bone in the reference
  const near = greyRelation(o.base, o.other, o.region, toBase(), { b: o.baseGrey, o: grey }, rnd);
  const O = [boneField(o.other, { soft: near.gain * o.baseGrey.soft + near.offset, bone: near.gain * o.baseGrey.bone + near.offset })];
  onProgress(0.88);
  const [src, dst] = fromBase ? [B, O] : [O, B];
  T = pullIn(pick(src, 0, 24_000), dst[0], T, weight, 30);
  onProgress(0.95);
  const fit = surfaceFit(B[0], O[0], o.region, toBase(), rnd);
  const rel = greyRelation(o.base, o.other, o.region, toBase(), { b: o.baseGrey, o: grey }, rnd);
  onProgress(1);
  return { T: toBase(), ...fit, ...rel };
}

/**
 * Whether the bone lies on the reference's clearly enough to say the position is right. Two scans of one
 * machine reach 80 % and more of the surface within half a mm; two machines (another sharpness, other
 * streaks) about 60 % with a median distance under 0.4 mm; a wrong place a tenth with no surface near.
 */
export function isSureCbct(f: CbctFit): boolean {
  return f.points > 400 && f.within05 >= 0.55 && f.median <= 0.45;
}

/** Whether there was enough of the jaw in both scans to compare at all. */
export const sawJaw = (f: CbctFit) => f.points > 400 && f.overlap >= 0.08;

/** How the grey values relate where the scans overlap in a position (for one set by hand). */
export function greyAt(base: Grid, other: Grid, baseGrey: Greys, otherGrey: Greys, T: Affine): { gain: number; offset: number } {
  const all: Region = { nx: 1, ny: 1, nz: 1, step: 1e9, data: new Uint8Array([1]) };
  return greyRelation(base, other, all, T, { b: baseGrey, o: differ(baseGrey, otherGrey) ? baseGrey : otherGrey }, random());
}
