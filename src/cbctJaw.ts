// Where a jaw is in the reference CBCT, for aligning another one on it (cbctAlign.ts): from the
// automatic segmentation when there is one, else from the bite – the maxilla above it, the mandible
// below, around the dental arch and not far beyond (the ramus rises beside the upper teeth, and the
// spine lies behind; what little of them is left does not fit and is dropped by the alignment).

import type { Frame, Vec3 } from './math';
import type { Affine } from './affine';
import { bitePlane } from './alignTargets';
import { CbctFit, FINE, Greys, Grid, Jaw, NoJaw, Region, alignCbct, differ, greysOf, isSureCbct, reduce } from './cbctAlign';
import { Volume } from './volume';

/** The automatic segmentation's classes on their own grid (index × gs, then toWorld). */
export interface JawLabels {
  nx: number;
  ny: number;
  nz: number;
  gs: Vec3;
  cls: Uint8Array;
  toWorld: number[] | null;
}
/** its classes of a jaw: bone, then teeth (src/ai/dsPlan.ts), and the canal in the mandible */
const CLASSES: Record<Jaw, number[]> = { upper: [1, 3], lower: [2, 4, 5] };

/** Spacing of the region's grid (mm). */
const STEP = 1.2;

/** A scan made ready for the alignment: reduced, with its typical grey values. */
export interface Prepared {
  grid: Grid;
  grey: Greys;
  /** the reduced scan as a volume (its first voxel is at `grid.origin`) */
  vol: Volume;
}

export function prepare(vol: Volume): Prepared {
  const grid = reduce(vol, FINE);
  const small = new Volume([grid.nx, grid.ny, grid.nz], grid.step, grid.data as Int16Array, { source: '' });
  return { grid, grey: greysOf(small.data, small.boneThreshold()), vol: small };
}

/** Mark the region around the jaw's own voxels, leaving out what is nearer to the other jaw's. */
function fromLabels(base: Grid, L: JawLabels, jaw: Jaw): Region | null {
  const own = new Set(CLASSES[jaw]), other = new Set(CLASSES[jaw === 'upper' ? 'lower' : 'upper']);
  const nx = Math.ceil((base.nx * base.step[0]) / STEP) + 1, ny = Math.ceil((base.ny * base.step[1]) / STEP) + 1, nz = Math.ceil((base.nz * base.step[2]) / STEP) + 1;
  const kind = new Uint8Array(nx * ny * nz); // 1 this jaw, 2 the other
  const M = L.toWorld ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  let n = 0;
  for (let k = 0; k < L.nz; k++)
    for (let j = 0; j < L.ny; j++)
      for (let i = 0; i < L.nx; i++) {
        const c = L.cls[i + L.nx * (j + L.ny * k)];
        if (!c) continue;
        const mine = own.has(c);
        if (!mine && !other.has(c)) continue;
        const x = i * L.gs[0], y = j * L.gs[1], z = k * L.gs[2];
        const a = Math.round((M[0] * x + M[1] * y + M[2] * z + M[3]) / STEP), b = Math.round((M[4] * x + M[5] * y + M[6] * z + M[7]) / STEP), d = Math.round((M[8] * x + M[9] * y + M[10] * z + M[11]) / STEP);
        if (a < 0 || b < 0 || d < 0 || a >= nx || b >= ny || d >= nz) continue;
        const o = a + nx * (b + ny * d);
        if (mine) (kind[o] = 1), n++;
        else if (!kind[o]) kind[o] = 2;
      }
  if (n < 5000) return null;
  // two steps outwards (2.4 mm: the surface lies well inside), both jaws at the same pace
  let cur = kind;
  for (let s = 0; s < 2; s++) {
    const next = cur.slice();
    for (let k = 1; k < nz - 1; k++)
      for (let j = 1; j < ny - 1; j++)
        for (let i = 1; i < nx - 1; i++) {
          const o = i + nx * (j + ny * k);
          if (cur[o]) continue;
          const v = [cur[o - 1], cur[o + 1], cur[o - nx], cur[o + nx], cur[o - nx * ny], cur[o + nx * ny]];
          if (v.includes(2)) next[o] = 2;
          else if (v.includes(1)) next[o] = 1;
        }
    cur = next;
  }
  return { nx, ny, nz, step: STEP, data: cur.map((v) => (v === 1 ? 1 : 0)) };
}

/** Height of the bite in the reference scan along the frame's up axis (mm). */
export function biteOf(base: Prepared, F: Frame): number {
  const o = base.grid.origin;
  return bitePlane(base.vol, F[2]) + o[0] * F[2][0] + o[1] * F[2][1] + o[2] * F[2][2];
}

/** The jaw above / below the bite, around the dental arch. */
function fromBite(base: Prepared, F: Frame, jaw: Jaw, bite: number): Region {
  const { grid: g, grey } = base;
  const [e1, e2, e3] = F;
  const at = (i: number, j: number, k: number) => [g.origin[0] + i * g.step[0], g.origin[1] + j * g.step[1], g.origin[2] + k * g.step[2]];
  // the arch: the brightest things near the bite
  let xs: number[] = [], ys: number[] = [];
  for (const level of [1.35, 0.9]) {
    const lim = grey.soft + level * (grey.bone - grey.soft);
    xs = [], ys = [];
    for (let k = 0; k < g.nz; k += 2)
      for (let j = 0; j < g.ny; j += 2)
        for (let i = 0; i < g.nx; i += 2) {
          if (g.data[i + g.nx * (j + g.ny * k)] < lim) continue;
          const p = at(i, j, k);
          if (Math.abs(p[0] * e3[0] + p[1] * e3[1] + p[2] * e3[2] - bite) > 12) continue;
          xs.push(p[0] * e1[0] + p[1] * e1[1] + p[2] * e1[2]);
          ys.push(p[0] * e2[0] + p[1] * e2[1] + p[2] * e2[2]);
        }
    if (xs.length > 1500) break;
  }
  const nx = Math.ceil((g.nx * g.step[0]) / STEP) + 1, ny = Math.ceil((g.ny * g.step[1]) / STEP) + 1, nz = Math.ceil((g.nz * g.step[2]) / STEP) + 1;
  const data = new Uint8Array(nx * ny * nz);
  if (xs.length > 200) {
    const q = (v: number[], f: number) => v.sort((a, b) => a - b)[Math.floor(f * (v.length - 1))];
    const side = jaw === 'upper' ? 6 : 14, back = jaw === 'upper' ? 6 : 22;
    const x0 = q(xs, 0.02) - side, x1 = q(xs, 0.98) + side;
    // (an arch is not deeper than about 60 mm: streaks and the spine further back do not count)
    const y0 = q(ys, 0.01) - 16, y1 = Math.min(q(ys, 0.97), y0 + 16 + 62) + back;
    const deep = jaw === 'upper' ? 42 : 50;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const x = i * STEP, y = j * STEP, z = k * STEP;
          const h = (x * e3[0] + y * e3[1] + z * e3[2] - bite) * (jaw === 'upper' ? 1 : -1);
          if (h < 0 || h > deep) continue;
          const a = x * e1[0] + y * e1[1] + z * e1[2], b = x * e2[0] + y * e2[1] + z * e2[2];
          if (a >= x0 && a <= x1 && b >= y0 && b <= y1) data[i + nx * (j + ny * k)] = 1;
        }
  }
  return { nx, ny, nz, step: STEP, data };
}

/** The part of the reference scan the alignment on a jaw goes by. */
export function jawRegion(base: Prepared, F: Frame, jaw: Jaw, labels: JawLabels | null, bite = biteOf(base, F)): Region {
  return (labels && fromLabels(base.grid, labels, jaw)) || fromBite(base, F, jaw, bite);
}

export interface JawAlignInput {
  base: Pick<Prepared, 'grid' | 'grey'>;
  other: Pick<Prepared, 'grid' | 'grey'>;
  frame: Frame;
  jaw: Jaw;
  labels: JawLabels | null;
  /** height of the bite along the frame's up axis (used without `labels`); found when not given */
  bite?: number;
  /** fine-tune from here instead of searching (a position set by hand) */
  start?: Affine;
}

const asPrepared = (p: Pick<Prepared, 'grid' | 'grey'>): Prepared => ({ ...p, vol: new Volume([p.grid.nx, p.grid.ny, p.grid.nz], p.grid.step, p.grid.data as Int16Array, { source: '' }) });

/** Align the other scan on a jaw of the reference (null: the jaw is not in both of them). */
export function alignJaw(o: JawAlignInput, onProgress: (f: number) => void = () => {}): CbctFit | null {
  const run = (grey: Greys, from: number, to: number): CbctFit | null => {
    const base = asPrepared({ grid: o.base.grid, grey });
    try {
      return alignCbct({ base: o.base.grid, other: o.other.grid, baseGrey: grey, otherGrey: o.other.grey, region: jawRegion(base, o.frame, o.jaw, o.labels, o.bite), start: o.start }, (f) => onProgress(from + (to - from) * f));
    } catch (e) {
      if (e instanceof NoJaw) return null;
      throw e;
    }
  };
  const first = run(o.base.grey, 0, 0.6);
  // (a small reference shows little to tell bone from soft tissue by: the other scan's grey values)
  if ((first && isSureCbct(first)) || !differ(o.base.grey, o.other.grey)) return first;
  const second = run(o.other.grey, 0.6, 1);
  return second && (!first || second.within05 * second.points > first.within05 * first.points) ? second : first;
}
