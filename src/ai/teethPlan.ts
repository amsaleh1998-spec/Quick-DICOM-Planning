// TotalSegmentator, task "teeth": each tooth on its own, the pulp, crowns, bridges and implants.
//
// Model: TotalSegmentator (Wasserthal J, et al. Radiology: Artificial Intelligence 2023,
// doi:10.1148/ryai.230024), task "teeth", Apache-2.0, trained by its authors on the ToothFairy3
// CBCT dataset (Bolelli F, et al., University of Modena and Reggio Emilia; reported as
// CC BY-NC-SA: non-commercial). Framework: nnU-Net (Isensee F, et al. Nature Methods 2021).
//
// The model works on a 0.5 mm grid around the teeth. TotalSegmentator finds them with a second
// model; here the same network looks at the whole scan once on a coarse grid (a few tiles).

import type { RGB } from '../segment';
import { CROWNS_LOWER, CROWNS_UPPER, IMPLANTS, PULP_LOWER, PULP_UPPER, isToothClass } from './aiClasses';
import type { DsLabel, NetPlan } from './dsPlan';
import type { Vec3 } from '../math';

/** plans.json of Dataset113_ToothFairy3, configuration 3d_lowres_high; axes: 0 = superior, 1 = anterior, 2 = right */
export const TEETH_NET: NetPlan = {
  name: 'TotalSegmentator',
  patch: [64, 160, 160],
  spacing: [0.5, 0.5, 0.5],
  // the network gives 32 feature maps; its last layer (78 classes) is applied after the blending
  channels: 32,
  want: [
    [0, 0, 1],
    [0, -1, 0],
    [-1, 0, 0],
  ],
  // ZScoreNormalization: mean and spread of the region itself
  norm: null,
};
/** the first, coarse look at the whole scan: only to find where the teeth are */
export const TEETH_FIND: NetPlan = { ...TEETH_NET, spacing: [0.85, 0.85, 0.85] };
/** classes of the network's last layer */
export const TEETH_CLASSES = 78;
/** what TotalSegmentator keeps around the teeth (mm) */
export const TEETH_AROUND = 10;

const FDI = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((t) => q * 10 + t));

/**
 * The network's classes → the app's: 8 bridge, 9 crown, 10 implant, 11–42 the teeth (FDI 11…48),
 * 46–77 their pulps. The rest (jaws, canals, sinuses, pharynx) is background here: outside the
 * teeth's region they would be cut off, and DentalSegmentator gives the jaws and canals whole.
 */
export const TEETH_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(TEETH_CLASSES);
  lut[8] = lut[9] = CROWNS_UPPER; // (sorted into the jaws by sortCrowns)
  lut[10] = IMPLANTS;
  FDI.forEach((f, i) => {
    lut[11 + i] = f;
    lut[46 + i] = f < 30 ? PULP_UPPER : PULP_LOWER;
  });
  return lut;
})();

/** Quiet tints, so a tooth stands out from the ones beside it. */
const TINTS: RGB[] = [
  [250, 240, 206],
  [214, 226, 238],
  [240, 219, 196],
  [217, 232, 214],
];
const order = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28, 48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];

export const TEETH_LABELS: DsLabel[] = [
  ...order.map((f, i) => ({ cls: f, original: `fdi${f}`, name: `Tooth ${f}`, color: TINTS[i % TINTS.length], opacity: 0.7 })),
  { cls: PULP_UPPER, original: 'pulp fdi 111–128', name: 'Upper pulp', color: [224, 72, 72], opacity: 1 },
  { cls: PULP_LOWER, original: 'pulp fdi 131–148', name: 'Lower pulp', color: [224, 72, 72], opacity: 1 },
  { cls: CROWNS_UPPER, original: 'crown, bridge', name: 'Upper crowns & bridges', color: [214, 190, 140], opacity: 1 },
  { cls: CROWNS_LOWER, original: 'crown, bridge', name: 'Lower crowns & bridges', color: [214, 190, 140], opacity: 1 },
  { cls: IMPLANTS, original: 'implant', name: 'Implants in the scan', color: [178, 186, 202], opacity: 1 },
];

export const TEETH_CREDIT = {
  project: 'https://github.com/wasserth/TotalSegmentator',
  paper: 'https://doi.org/10.1148/ryai.230024',
  license: 'https://www.apache.org/licenses/LICENSE-2.0',
  datasetPaper: 'https://openaccess.thecvf.com/content/CVPR2025/html/Bolelli_Segmenting_Maxillofacial_Structures_in_CBCT_Volumes_CVPR_2025_paper.html',
  dataset: 'https://toothfairy3.grand-challenge.org/dataset/',
  datasetLicense: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
};

/**
 * Where the teeth are, from the labels of the coarse look (any class > 0): the box of its large
 * pieces, `around` mm wider; null without teeth. `gs`: the labels' spacing.
 */
export function teethBox(cls: Uint8Array, n: [number, number, number], gs: Vec3, around = TEETH_AROUND): { lo: Vec3; hi: Vec3 } | null {
  const [nx, ny, nz] = n;
  const seen = new Uint8Array(cls.length);
  const parts: { size: number; lo: Vec3; hi: Vec3 }[] = [];
  const stack: number[] = [];
  let total = 0;
  for (let s = 0; s < cls.length; s++) {
    if (!cls[s] || seen[s]) continue;
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    let size = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const o = stack.pop()!;
      size++;
      const p = [o % nx, Math.floor(o / nx) % ny, Math.floor(o / (nx * ny))];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]);
        hi[a] = Math.max(hi[a], p[a]);
      }
      const go = (q: number, ok: boolean) => {
        if (!ok || !cls[q] || seen[q]) return;
        seen[q] = 1;
        stack.push(q);
      };
      go(o - 1, p[0] > 0);
      go(o + 1, p[0] < nx - 1);
      go(o - nx, p[1] > 0);
      go(o + nx, p[1] < ny - 1);
      go(o - nx * ny, p[2] > 0);
      go(o + nx * ny, p[2] < nz - 1);
    }
    total += size;
    parts.push({ size, lo, hi });
  }
  const vox = gs[0] * gs[1] * gs[2];
  const big = parts.filter((p) => p.size * vox >= 60 && p.size >= total * 0.01);
  if (!big.length) return null;
  const at = (a: number, f: (p: (typeof big)[number]) => number, m: (...v: number[]) => number) => m(...big.map(f)) * gs[a];
  return {
    lo: [0, 1, 2].map((a) => at(a, (p) => p.lo[a], Math.min) - around) as Vec3,
    hi: [0, 1, 2].map((a) => at(a, (p) => p.hi[a], Math.max) + around) as Vec3,
  };
}

/**
 * Crumbs of a tooth's class away from the tooth (less than 1/20 of it, at most 12 mm³) become
 * background. Changes `cls` and `counts` in place.
 */
export function dropCrumbs(cls: Uint8Array, n: [number, number, number], gs: Vec3, counts: number[]) {
  const [nx, ny] = n;
  const nxy = nx * ny;
  const vox = gs[0] * gs[1] * gs[2];
  const seen = new Uint8Array(cls.length);
  const parts = new Map<number, number[][]>();
  for (let s = 0; s < cls.length; s++) {
    const c = cls[s];
    if (!c || seen[s] || !isToothClass(c)) continue;
    const list = [s];
    seen[s] = 1;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const x = o % nx, y = Math.floor(o / nx) % ny;
      if (x > 0 && cls[o - 1] === c && !seen[o - 1]) (seen[o - 1] = 1), list.push(o - 1);
      if (x < nx - 1 && cls[o + 1] === c && !seen[o + 1]) (seen[o + 1] = 1), list.push(o + 1);
      if (y > 0 && cls[o - nx] === c && !seen[o - nx]) (seen[o - nx] = 1), list.push(o - nx);
      if (y < ny - 1 && cls[o + nx] === c && !seen[o + nx]) (seen[o + nx] = 1), list.push(o + nx);
      if (o >= nxy && cls[o - nxy] === c && !seen[o - nxy]) (seen[o - nxy] = 1), list.push(o - nxy);
      if (o + nxy < cls.length && cls[o + nxy] === c && !seen[o + nxy]) (seen[o + nxy] = 1), list.push(o + nxy);
    }
    if (!parts.has(c)) parts.set(c, []);
    // (only the pieces small enough to be crumbs need their voxels again)
    parts.get(c)!.push(list.length * vox <= 12 ? list : ({ length: list.length } as number[]));
  }
  for (const [c, list] of parts) {
    const most = Math.max(...list.map((l) => l.length));
    for (const l of list) {
      if (l.length * vox > 12 || l.length * 20 > most) continue;
      for (const o of l) cls[o] = 0;
      counts[c] -= l.length;
      counts[0] += l.length;
    }
  }
}

/**
 * One tooth with two numbers (a molar with a missing neighbour, say half 17 and half 18): the two
 * parts meet in a cut through the tooth, while two real teeth only touch. It becomes the larger part's,
 * or, when they are about the same size, the one nearer the front. Changes `cls` and `counts` in place.
 */
export function joinSplit(cls: Uint8Array, n: [number, number, number], gs: Vec3, counts: number[]) {
  const [nx, ny, nz] = n;
  const step = [1, nx, nx * ny];
  const face = [gs[1] * gs[2], gs[0] * gs[2], gs[0] * gs[1]];
  // size of the contact between every two teeth, per direction
  const touch = new Map<number, number[]>();
  for (let k = 0, o = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, o++) {
        const c = cls[o];
        if (!c || !isToothClass(c)) continue;
        for (let a = 0; a < 3; a++) {
          if ((a === 0 ? i : a === 1 ? j : k) + 1 >= n[a]) continue;
          const d = cls[o + step[a]];
          if (d === c || !d || !isToothClass(d)) continue;
          const key = Math.min(c, d) * 256 + Math.max(c, d);
          let t = touch.get(key);
          if (!t) touch.set(key, (t = [0, 0, 0]));
          t[a] += face[a];
        }
      }
  const vox = gs[0] * gs[1] * gs[2];
  const become = new Uint8Array(256).map((_, i) => i);
  for (const [key, t] of [...touch].sort((x, y) => Math.hypot(...y[1]) - Math.hypot(...x[1]))) {
    // (the same quadrant: across the midline or the bite they are two teeth)
    let a = become[key >> 8], b = become[key & 255];
    if (a === b || Math.floor(a / 10) !== Math.floor(b / 10)) continue;
    const area = Math.hypot(t[0], t[1], t[2]);
    // measured: 1.7–2.9 in a split tooth, up to 0.4 between neighbours
    if (area < 25 || area < 0.9 * (Math.min(counts[a], counts[b]) * vox) ** (2 / 3)) continue;
    if (a > b) [a, b] = [b, a];
    const [from, to] = counts[b] > 1.5 * counts[a] ? [a, b] : [b, a];
    for (let c = 0; c < 256; c++) if (become[c] === from) become[c] = to;
    counts[to] += counts[from];
    counts[from] = 0;
  }
  if (become.every((c, i) => c === i)) return;
  for (let o = 0; o < cls.length; o++) cls[o] = become[cls[o]];
}

/**
 * The network has one class for the crowns (and one for the bridges) of both jaws: each voxel goes to
 * the jaw of the tooth it is connected to (the nearest through the crown), a piece on no tooth to the
 * jaw whose teeth are nearer in height. Changes `cls` and `counts` in place.
 */
export function sortCrowns(cls: Uint8Array, n: [number, number, number], counts: number[]) {
  const [nx, ny, nz] = n;
  const nxy = nx * ny;
  const crowns: number[] = [];
  // middle of each jaw's teeth
  const mid = [0, 1].map(() => ({ c: 0, p: [0, 0, 0] }));
  for (let o = 0; o < cls.length; o++) {
    const c = cls[o];
    if (c === CROWNS_UPPER || c === CROWNS_LOWER) crowns.push(o);
    else if (isToothClass(c)) {
      const m = mid[c < 30 ? 0 : 1];
      m.c++;
      m.p[0] += o % nx;
      m.p[1] += Math.floor(o / nx) % ny;
      m.p[2] += Math.floor(o / nxy);
    }
  }
  if (!crowns.length) return;
  const TODO = 255;
  for (const o of crowns) cls[o] = TODO;
  const beside = (o: number) => {
    const x = o % nx, y = Math.floor(o / nx) % ny, z = Math.floor(o / nxy);
    return [x > 0 ? o - 1 : -1, x < nx - 1 ? o + 1 : -1, y > 0 ? o - nx : -1, y < ny - 1 ? o + nx : -1, z > 0 ? o - nxy : -1, z < nz - 1 ? o + nxy : -1];
  };
  // from the teeth outwards, one layer at a time
  let front: [number, number][] = [];
  for (const o of crowns)
    for (const q of beside(o))
      if (q >= 0 && isToothClass(cls[q])) {
        front.push([o, cls[q] < 30 ? CROWNS_UPPER : CROWNS_LOWER]);
        break;
      }
  while (front.length) {
    const next: [number, number][] = [];
    for (const [o, c] of front) {
      if (cls[o] !== TODO) continue;
      cls[o] = c;
      for (const q of beside(o)) if (q >= 0 && cls[q] === TODO) next.push([q, c]);
    }
    front = next;
  }
  const [u, l] = mid.map((m) => m.p.map((v) => v / Math.max(1, m.c)));
  const d = u.map((v, a) => v - l[a]);
  const half = u.reduce((s, v, a) => s + ((v + l[a]) / 2) * d[a], 0);
  counts[CROWNS_UPPER] = counts[CROWNS_LOWER] = 0;
  for (const o of crowns) {
    if (cls[o] === TODO) {
      const h = (o % nx) * d[0] + (Math.floor(o / nx) % ny) * d[1] + Math.floor(o / nxy) * d[2];
      cls[o] = !mid[1].c || (mid[0].c && h >= half) ? CROWNS_UPPER : CROWNS_LOWER;
    }
    counts[cls[o]]++;
  }
}
