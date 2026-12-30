// The passive model as a terrain along the path of insertion.
//
// Seen along the path of insertion d (the direction the guide moves as it is seated), blocking out
// the undercuts fills everything behind the first surface a line parallel to d meets: the
// blocked-out model is a terrain, w <= H(u, v), with w measured against d (W = -d, towards the
// guide) and (u, v) across it. Moving its surface outward by the offset o (the clearance between
// guide and model) is the dilation of that terrain by a ball of radius o – again a terrain:
// Hp(p) = max over |q - p| <= o of H(q) + sqrt(o² - |q - p|²).
//
// Terrains are sampled on a regular (u, v) grid; between samples they are bilinear. The guide is
// built on a 3D grid whose (u, v) nodes are these samples, so its fitting surface lies exactly on
// the passive model (see field.ts). Plain arithmetic: runs in a worker and in node.

import { Vec3, cross, normalize } from '../../math';

/** The path frame: W = -d (out of the model, towards the guide), U and V across it. */
export interface PathFrame {
  U: Vec3;
  V: Vec3;
  W: Vec3;
}

export function pathFrame(d: Vec3): PathFrame {
  const W = normalize([-d[0], -d[1], -d[2]]);
  const U = normalize(Math.abs(W[2]) < 0.9 ? cross([0, 0, 1], W) : cross([1, 0, 0], W));
  return { U, V: cross(W, U), W };
}

export const toFrame = (f: PathFrame, p: ArrayLike<number>, o = 0): Vec3 => [
  p[o] * f.U[0] + p[o + 1] * f.U[1] + p[o + 2] * f.U[2],
  p[o] * f.V[0] + p[o + 1] * f.V[1] + p[o + 2] * f.V[2],
  p[o] * f.W[0] + p[o + 1] * f.W[1] + p[o + 2] * f.W[2],
];
export const fromFrame = (f: PathFrame, u: number, v: number, w: number): Vec3 => [
  u * f.U[0] + v * f.V[0] + w * f.W[0],
  u * f.U[1] + v * f.V[1] + w * f.W[1],
  u * f.U[2] + v * f.V[2] + w * f.W[2],
];

/** A terrain sampled at (u0 + i h, v0 + j h); -Infinity where there is no model. */
export interface Terrain {
  u0: number;
  v0: number;
  h: number;
  nu: number;
  nv: number;
  H: Float32Array;
}

export const NONE = -Infinity;

/** An empty terrain covering [u0, u1] × [v0, v1] (grid nodes snapped to multiples of h). */
export function emptyTerrain(u0: number, v0: number, u1: number, v1: number, h: number): Terrain {
  const a = Math.floor(u0 / h) * h, b = Math.floor(v0 / h) * h;
  const nu = Math.max(2, Math.ceil((u1 - a) / h) + 1), nv = Math.max(2, Math.ceil((v1 - b) / h) + 1);
  return { u0: a, v0: b, h, nu, nv, H: new Float32Array(nu * nv).fill(NONE) };
}

/**
 * The blocked-out model: for every grid node, the highest point (largest w) of the mesh above it
 * (triangles rasterised with their exact, barycentric heights). `pos` in world mm.
 */
export function rasterize(t: Terrain, pos: ArrayLike<number>, idx: ArrayLike<number>, f: PathFrame): Terrain {
  const { u0, v0, h, nu, nv, H } = t;
  const nvx = pos.length / 3;
  const U = new Float64Array(nvx), V = new Float64Array(nvx), Wc = new Float64Array(nvx);
  for (let i = 0; i < nvx; i++) {
    const q = toFrame(f, pos, i * 3);
    U[i] = (q[0] - u0) / h;
    V[i] = (q[1] - v0) / h;
    Wc[i] = q[2];
  }
  const eps = 1e-7;
  for (let k = 0; k < idx.length; k += 3) {
    const a = idx[k], b = idx[k + 1], c = idx[k + 2];
    const ax = U[a], ay = V[a], bx = U[b], by = V[b], cx = U[c], cy = V[c];
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-12) continue; // seen edge-on: its edges are covered by its neighbours
    const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - eps)), i1 = Math.min(nu - 1, Math.floor(Math.max(ax, bx, cx) + eps));
    const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - eps)), j1 = Math.min(nv - 1, Math.floor(Math.max(ay, by, cy) + eps));
    const wa = Wc[a], wb = Wc[b], wc = Wc[c];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const l1 = ((bx - i) * (cy - j) - (cx - i) * (by - j)) / det;
        const l2 = ((cx - i) * (ay - j) - (ax - i) * (cy - j)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -eps || l2 < -eps || l3 < -eps) continue;
        const w = l1 * wa + l2 * wb + l3 * wc;
        const o = i + j * nu;
        if (w > H[o]) H[o] = w;
      }
  }
  return t;
}

/**
 * Make the terrain cover the mesh everywhere, not only at its nodes: between nodes the terrain is
 * bilinear, and on a steep wall that can pass below the surface (by up to the wall's slope × the grid
 * step). The mesh is sampled densely (every triangle, at a third of the grid step); in each cell,
 * how far the surface rises above the bilinear terrain is added to the cell's four corners – the
 * smallest lift that keeps every sample on or under the terrain. Returns the largest lift.
 */
export function cover(t: Terrain, pos: ArrayLike<number>, idx: ArrayLike<number>, f: PathFrame): number {
  const { u0, v0, h, nu, nv, H } = t;
  const nvx = pos.length / 3;
  const U = new Float64Array(nvx), V = new Float64Array(nvx), Wc = new Float64Array(nvx);
  for (let i = 0; i < nvx; i++) {
    const q = toFrame(f, pos, i * 3);
    U[i] = (q[0] - u0) / h;
    V[i] = (q[1] - v0) / h;
    Wc[i] = q[2];
  }
  const deficit = new Float32Array((nu - 1) * (nv - 1));
  const cellMax = new Float32Array((nu - 1) * (nv - 1)).fill(NONE);
  const sample = (x: number, y: number, w: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= nu - 1 || j >= nv - 1) return;
    const o = i + j * nu;
    const a = H[o], b = H[o + 1], c = H[o + nu], d = H[o + nu + 1];
    if (a === NONE || b === NONE || c === NONE || d === NONE) return;
    const fx = x - i, fy = y - j;
    const lin = a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
    const k = i + j * (nu - 1);
    if (w - lin > deficit[k]) deficit[k] = w - lin;
    if (w > cellMax[k]) cellMax[k] = w;
  };
  for (let k = 0; k < idx.length; k += 3) {
    const a = idx[k], b = idx[k + 1], c = idx[k + 2];
    // samples at a third of the grid step across the triangle (in the grid's units)
    const len = Math.max(Math.hypot(U[b] - U[a], V[b] - V[a]), Math.hypot(U[c] - U[a], V[c] - V[a]), Math.hypot(U[c] - U[b], V[c] - V[b]));
    const n = Math.max(1, Math.ceil(len * 3));
    for (let p = 0; p <= n; p++)
      for (let q = 0; p + q <= n; q++) {
        const l2 = p / n, l3 = q / n, l1 = 1 - l2 - l3;
        sample(l1 * U[a] + l2 * U[b] + l3 * U[c], l1 * V[a] + l2 * V[b] + l3 * V[c], l1 * Wc[a] + l2 * Wc[b] + l3 * Wc[c]);
      }
  }
  // each node: the largest lift of the cells around it. A cell a steep wall runs through (the
  // surface rises well above the bilinear terrain: a tooth's side, seen along the path) has its four
  // corners raised to its highest point instead – so the wall stands a cell's width out, evenly all
  // round, rather than as a comb of nodes lifted by different amounts
  const lift = new Float32Array(nu * nv);
  const raise = new Float32Array(nu * nv).fill(NONE);
  const WALL = 0.15;
  let most = 0;
  for (let j = 0; j < nv - 1; j++)
    for (let i = 0; i < nu - 1; i++) {
      const k = i + j * (nu - 1);
      const d = deficit[k];
      if (d <= 0) continue;
      most = Math.max(most, d);
      const corners = [i + j * nu, i + 1 + j * nu, i + (j + 1) * nu, i + 1 + (j + 1) * nu];
      if (d > WALL) {
        for (const o of corners) if (cellMax[k] > raise[o]) raise[o] = cellMax[k];
      } else for (const o of corners) if (d > lift[o]) lift[o] = d;
    }
  for (let o = 0; o < H.length; o++) if (H[o] !== NONE) H[o] = Math.max(H[o] + lift[o], raise[o]);
  return most;
}

/** The terrain moved outward by r (dilation by a ball): every node takes the highest hemisphere over its neighbours. */
export function dilate(t: Terrain, r: number): Terrain {
  const { nu, nv, h, H } = t;
  if (r <= 0) return { ...t, H: H.slice() };
  const R = Math.floor(r / h + 1e-9);
  const offs: { di: number; dj: number; lift: number }[] = [];
  for (let dj = -R; dj <= R; dj++)
    for (let di = -R; di <= R; di++) {
      const d2 = (di * di + dj * dj) * h * h;
      if (d2 <= r * r + 1e-12) offs.push({ di, dj, lift: Math.sqrt(Math.max(0, r * r - d2)) });
    }
  const out = new Float32Array(nu * nv).fill(NONE);
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      let best = NONE;
      for (const { di, dj, lift } of offs) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
        const v = H[ii + jj * nu];
        if (v !== NONE && v + lift > best) best = v + lift;
      }
      out[i + j * nu] = best;
    }
  return { ...t, H: out };
}

/** Bilinear height at (u, v); NONE where a corner has no model or outside. */
export function terrainAt(t: Terrain, u: number, v: number): number {
  const x = (u - t.u0) / t.h, y = (v - t.v0) / t.h;
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= t.nu - 1 || j >= t.nv - 1) {
    // on the last row / column exactly
    if (i === t.nu - 1 && x - i < 1e-9 && j >= 0 && j < t.nv) return t.H[i + Math.min(j, t.nv - 1) * t.nu];
    return NONE;
  }
  const fx = x - i, fy = y - j;
  const o = i + j * t.nu;
  const a = t.H[o], b = t.H[o + 1], c = t.H[o + t.nu], d = t.H[o + t.nu + 1];
  if (a === NONE || b === NONE || c === NONE || d === NONE) return NONE;
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/**
 * Close small holes (scan gaps) and give the terrain a skirt around the model: a node without
 * model takes the lowest of its neighbours within `r` (mm) – so a guide margin near the scan's edge
 * still has something to lie on. Nodes further away stay empty.
 */
export function fillGaps(t: Terrain, r: number): Terrain {
  const { nu, nv, h, H } = t;
  const R = Math.max(1, Math.round(r / h));
  const out = H.slice();
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const o = i + j * nu;
      if (H[o] !== NONE) continue;
      let lo = Infinity, any = false;
      for (let dj = -R; dj <= R; dj++)
        for (let di = -R; di <= R; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nu || jj >= nv || di * di + dj * dj > R * R) continue;
          const v = H[ii + jj * nu];
          if (v !== NONE) {
            any = true;
            if (v < lo) lo = v;
          }
        }
      if (any) out[o] = lo;
    }
  return { ...t, H: out };
}

/**
 * How deep each mesh vertex lies under the blocked-out terrain (0: on it – seen from the guide; > 0:
 * in an undercut, the blockout fills over it).
 */
export function undercutDepth(t: Terrain, pos: ArrayLike<number>, f: PathFrame): Float32Array {
  const out = new Float32Array(pos.length / 3);
  for (let i = 0; i < out.length; i++) {
    const q = toFrame(f, pos, i * 3);
    const H = terrainAt(t, q[0], q[1]);
    out[i] = H === NONE ? 0 : Math.max(0, H - q[2]);
  }
  return out;
}

/**
 * The terrain as a mesh (world coordinates) where all four corners of a cell have model. With
 * `floor` (a w level), closed at its edges by walls straight down to it and a flat base there: the
 * blocked-out model reads as a solid round the scan, not a sheet whose edges hang in the air.
 */
export function terrainMesh(t: Terrain, f: PathFrame, floor?: number): { pos: Float32Array; idx: Uint32Array } {
  const { nu, nv, h, H, u0, v0 } = t;
  const map = new Int32Array(nu * nv).fill(-1);
  const low = floor === undefined ? null : new Int32Array(nu * nv).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  const vert = (i: number, j: number) => {
    const o = i + j * nu;
    if (map[o] < 0) {
      map[o] = pos.length / 3;
      const p = fromFrame(f, u0 + i * h, v0 + j * h, H[o]);
      pos.push(p[0], p[1], p[2]);
    }
    return map[o];
  };
  const base = (i: number, j: number) => {
    const o = i + j * nu;
    if (low![o] < 0) {
      low![o] = pos.length / 3;
      const p = fromFrame(f, u0 + i * h, v0 + j * h, Math.min(floor!, H[o]));
      pos.push(p[0], p[1], p[2]);
    }
    return low![o];
  };
  const cell = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= nu - 1 || j >= nv - 1) return false;
    const o = i + j * nu;
    return H[o] !== NONE && H[o + 1] !== NONE && H[o + nu] !== NONE && H[o + nu + 1] !== NONE;
  };
  // a wall under the edge p -> q (the cell on its left): outward, away from the cell
  const wall = (pi: number, pj: number, qi: number, qj: number) => {
    const pt = vert(pi, pj), qt = vert(qi, qj), pb = base(pi, pj), qb = base(qi, qj);
    idx.push(pt, pb, qb, pt, qb, qt);
  };
  for (let j = 0; j < nv - 1; j++)
    for (let i = 0; i < nu - 1; i++) {
      if (!cell(i, j)) continue;
      // the diagonal from (i, j) to (i+1, j+1), as the guide mesher's tetrahedra split the cells
      const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
      idx.push(a, b, d, a, d, c); // normals towards +W (the guide's side)
      if (!low) continue;
      // the cell's sides counter-clockwise (seen from +W), each walled where no cell lies beyond it
      if (!cell(i, j - 1)) wall(i, j, i + 1, j);
      if (!cell(i + 1, j)) wall(i + 1, j, i + 1, j + 1);
      if (!cell(i, j + 1)) wall(i + 1, j + 1, i, j + 1);
      if (!cell(i - 1, j)) wall(i, j + 1, i, j);
    }
  // the flat base (facing -W): a strip per run of cells along a row, zipped between the base's
  // vertices on its two sides (the walls' and the other runs' ends: no T-junctions, watertight)
  if (low) {
    const runs: [number, number, number][] = [];
    for (let j = 0; j < nv - 1; j++)
      for (let i = 0; i < nu - 1; i++) {
        if (!cell(i, j) || cell(i - 1, j)) continue;
        let e = i;
        while (cell(e + 1, j)) e++;
        runs.push([j, i, e + 1]);
        base(i, j), base(e + 1, j), base(i, j + 1), base(e + 1, j + 1);
      }
    const along = (j: number, i0: number, i1: number) => {
      const out: number[] = [];
      for (let i = i0; i <= i1; i++) if (low[i + j * nu] >= 0) out.push(i);
      return out;
    };
    for (const [j, i0, i1] of runs) {
      const A = along(j, i0, i1), B = along(j + 1, i0, i1);
      let pa = 0, pb = 0;
      while (pa < A.length - 1 || pb < B.length - 1) {
        if (pb === B.length - 1 || (pa < A.length - 1 && A[pa + 1] <= B[pb + 1])) {
          idx.push(low[A[pa] + j * nu], low[B[pb] + (j + 1) * nu], low[A[pa + 1] + j * nu]);
          pa++;
        } else {
          idx.push(low[A[pa] + j * nu], low[B[pb] + (j + 1) * nu], low[B[pb + 1] + (j + 1) * nu]);
          pb++;
        }
      }
    }
  }
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

/** The cells of the terrain whose four corners are in `mask`, as a mesh (world), lifted `lift` mm towards the guide. */
export function maskMesh(t: Terrain, f: PathFrame, mask: Uint8Array, lift = 0.05): { pos: Float32Array; idx: Uint32Array } | null {
  const { nu, nv, h, H, u0, v0 } = t;
  const map = new Int32Array(nu * nv).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  const vert = (i: number, j: number) => {
    const o = i + j * nu;
    if (map[o] < 0) {
      map[o] = pos.length / 3;
      const p = fromFrame(f, u0 + i * h, v0 + j * h, H[o] + lift);
      pos.push(p[0], p[1], p[2]);
    }
    return map[o];
  };
  for (let j = 0; j < nv - 1; j++)
    for (let i = 0; i < nu - 1; i++) {
      const o = i + j * nu;
      if (!mask[o] || !mask[o + 1] || !mask[o + nu] || !mask[o + nu + 1]) continue;
      if (H[o] === NONE || H[o + 1] === NONE || H[o + nu] === NONE || H[o + nu + 1] === NONE) continue;
      const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
      idx.push(a, b, d, a, d, c);
    }
  return idx.length ? { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) } : null;
}
