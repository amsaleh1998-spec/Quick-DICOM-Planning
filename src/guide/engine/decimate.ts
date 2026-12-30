// Reducing the guide's mesh to a size a slicer handles easily, without losing what is exact.
//
// Half-edge collapses (a vertex moved onto a neighbour and removed) in order of the error they add,
// measured with quadrics (the squared distances to the planes of the original triangles around a
// vertex – Garland & Heckbert), stopping at a tolerance or a triangle count. No vertex moves to a
// new position, so what is exact stays exact:
//   - bore and drill-channel vertices (tags 2, 3) are never removed;
//   - a fitting-surface vertex (tag 1) only goes onto another one, and the triangles that result must
//     still lie on the passive model (within `fitTol`);
//   - a housing's flat top (tag 4) only goes onto its own plane's vertices;
//   - no triangle may come to lie inside the passive model or a bore, or turn over.
// Everything works in the path frame (w along the path), where the passive model is w = Hp(u, v).

import { NONE, Terrain, terrainAt } from './terrain';

export interface DecimateOptions {
  /** largest distance from the original surface (mm) for free surface */
  tol: number;
  /** stop at this many triangles (if reached before the tolerance) */
  target?: number;
  /** the passive model (frame coordinates): never entered; the fitting surface stays on it */
  Hp?: Terrain;
  fitTol?: number;
  /** bores and drill channels (frame coordinates): never entered by a triangle */
  bores?: { a: number[]; d: number[]; r: number; half?: boolean }[];
}

/** A binary heap of (cost, vertex, stamp). */
class Heap {
  cost: number[] = [];
  v: number[] = [];
  st: number[] = [];
  get size() {
    return this.cost.length;
  }
  push(c: number, v: number, s: number) {
    const { cost, v: vv, st } = this;
    let i = cost.length;
    cost.push(c);
    vv.push(v);
    st.push(s);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cost[p] <= c) break;
      cost[i] = cost[p];
      vv[i] = vv[p];
      st[i] = st[p];
      i = p;
    }
    cost[i] = c;
    vv[i] = v;
    st[i] = s;
  }
  pop(): [number, number, number] {
    const { cost, v, st } = this;
    const top: [number, number, number] = [cost[0], v[0], st[0]];
    const lc = cost.pop()!, lv = v.pop()!, ls = st.pop()!;
    const n = cost.length;
    if (n) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mc = lc;
        if (l < n && cost[l] < mc) (m = l), (mc = cost[l]);
        if (r < n && cost[r] < mc) (m = r), (mc = cost[r]);
        if (m === i) break;
        cost[i] = cost[m];
        v[i] = v[m];
        st[i] = st[m];
        i = m;
      }
      cost[i] = lc;
      v[i] = lv;
      st[i] = ls;
    }
    return top;
  }
}

/**
 * Decimate a closed mesh in place (positions untouched; returns the new index list). `tag` per
 * vertex as above. Returns the kept triangles.
 */
export function decimate(pos: Float32Array, idx: Uint32Array, tag: Uint8Array, o: DecimateOptions): Uint32Array {
  const nv = pos.length / 3, nt = idx.length / 3;
  const I = Int32Array.from(idx);
  const alive = new Uint8Array(nt).fill(1);
  let triangles = nt;
  // vertex → its triangles
  const vf: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) vf[I[t * 3 + j]].push(t);
  // quadrics (10 coefficients of the symmetric 4×4)
  const Q = new Float64Array(nv * 10);
  for (let t = 0; t < nt; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const L = Math.hypot(nx, ny, nz);
    if (L < 1e-14) continue;
    nx /= L;
    ny /= L;
    nz /= L;
    const d = -(nx * pos[a] + ny * pos[a + 1] + nz * pos[a + 2]);
    const q = [nx * nx, nx * ny, nx * nz, nx * d, ny * ny, ny * nz, ny * d, nz * nz, nz * d, d * d];
    for (let j = 0; j < 3; j++) {
      const v = I[t * 3 + j] * 10;
      for (let k = 0; k < 10; k++) Q[v + k] += q[k];
    }
  }
  const err = (v: number, x: number, y: number, z: number) => {
    const q = v * 10;
    return Math.max(
      0,
      Q[q] * x * x + 2 * Q[q + 1] * x * y + 2 * Q[q + 2] * x * z + 2 * Q[q + 3] * x + Q[q + 4] * y * y + 2 * Q[q + 5] * y * z + 2 * Q[q + 6] * y + Q[q + 7] * z * z + 2 * Q[q + 8] * z + Q[q + 9],
    );
  };
  const removable = (v: number) => tag[v] !== 2 && tag[v] !== 3;
  const allowed = (v: number, w: number) => {
    const a = tag[v], b = tag[w];
    if (a === 2 || a === 3) return false;
    if (a === 1) return b === 1;
    if (a === 4) return b === 4; // (tops are apart: a top's vertex only meets its own top's)
    return true;
  };
  const neighboursOf = (v: number, out: Set<number>) => {
    out.clear();
    for (const t of vf[v]) for (let j = 0; j < 3; j++) if (I[t * 3 + j] !== v) out.add(I[t * 3 + j]);
    return out;
  };
  const fitTol = o.fitTol ?? 0.01;
  const Hp = o.Hp;
  const bores = o.bores ?? [];
  const sample = (x: number, y: number, z: number, fitting: boolean): boolean => {
    if (Hp) {
      const H = terrainAt(Hp, x, y);
      if (H !== NONE) {
        if (z < H - fitTol) return false;
        if (fitting && z > H + fitTol) return false;
      }
    }
    for (const b of bores) {
      const qx = x - b.a[0], qy = y - b.a[1], qz = z - b.a[2];
      const ax = qx * b.d[0] + qy * b.d[1] + qz * b.d[2];
      if (b.half && ax < 0) continue;
      const r = Math.hypot(qx - ax * b.d[0], qy - ax * b.d[1], qz - ax * b.d[2]);
      if (r < b.r - 0.002) return false;
    }
    return true;
  };
  const na = new Set<number>(), nb = new Set<number>();
  /** can v go onto w? (the triangles round v, with v at w) */
  const valid = (v: number, w: number): boolean => {
    if (!allowed(v, w)) return false;
    // link condition: v and w share exactly two neighbours (the edge's two triangles)
    neighboursOf(v, na);
    neighboursOf(w, nb);
    let common = 0;
    for (const x of na) if (nb.has(x)) common++;
    if (common !== 2) return false;
    const px = pos[w * 3], py = pos[w * 3 + 1], pz = pos[w * 3 + 2];
    // (the shape of the triangles round v now: a collapse may not leave one thinner than the
    // thinnest of them, below a tenth – slivers the mesher made do not block the collapses that clear them)
    let q0 = Infinity;
    for (const t of vf[v]) {
      const A0 = [pos[I[t * 3] * 3], pos[I[t * 3] * 3 + 1], pos[I[t * 3] * 3 + 2]];
      const B0 = [pos[I[t * 3 + 1] * 3], pos[I[t * 3 + 1] * 3 + 1], pos[I[t * 3 + 1] * 3 + 2]];
      const C0 = [pos[I[t * 3 + 2] * 3], pos[I[t * 3 + 2] * 3 + 1], pos[I[t * 3 + 2] * 3 + 2]];
      const e = Math.max(dist(A0, B0), dist(B0, C0), dist(C0, A0));
      q0 = Math.min(q0, Math.hypot(...cross3(A0, B0, C0)) / (e * e || 1));
    }
    const qMin = Math.min(0.1, q0);
    for (const t of vf[v]) {
      const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
      if (a === w || b === w || c === w) continue;
      const P = (k: number) => (k === v ? [px, py, pz] : [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]]);
      const A0 = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]], B0 = [pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]], C0 = [pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]];
      const A = P(a), B = P(b), C = P(c);
      const n0 = cross3(A0, B0, C0), n1 = cross3(A, B, C);
      const l0 = Math.hypot(...n0), l1 = Math.hypot(...n1);
      if (l1 < 1e-9) return false;
      if ((n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) / (l0 * l1 || 1) < 0.2) return false;
      const e = Math.max(dist(A, B), dist(B, C), dist(C, A));
      if (l1 / (e * e) < qMin) return false;
      // the new triangle stays out of the passive model and the bores; on the fitting surface it stays on it
      const fitting = tag[a] === 1 && tag[b] === 1 && tag[c] === 1;
      for (const [f, g, hh] of [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]])
        if (!sample(f * A[0] + g * B[0] + hh * C[0], f * A[1] + g * B[1] + hh * C[1], f * A[2] + g * B[2] + hh * C[2], fitting)) return false;
    }
    return true;
  };
  const best = (v: number): { c: number; w: number } | null => {
    let bc = Infinity, bw = -1;
    for (const t of vf[v])
      for (let j = 0; j < 3; j++) {
        const w = I[t * 3 + j];
        if (w === v || !allowed(v, w)) continue;
        const c = err(v, pos[w * 3], pos[w * 3 + 1], pos[w * 3 + 2]);
        if (c < bc) (bc = c), (bw = w);
      }
    return bw < 0 ? null : { c: bc, w: bw };
  };
  const stamp = new Int32Array(nv);
  const heap = new Heap();
  const limit = o.tol * o.tol;
  for (let v = 0; v < nv; v++) {
    if (!removable(v) || !vf[v].length) continue;
    const b = best(v);
    if (b && b.c <= limit) heap.push(b.c, v, 0);
  }
  const target = o.target ?? 0;
  const touched = new Set<number>();
  while (heap.size && triangles > target) {
    const [c, v, s] = heap.pop();
    if (s !== stamp[v] || !vf[v].length || c > limit) continue;
    // the cheapest valid target
    const cands: { c: number; w: number }[] = [];
    neighboursOf(v, na);
    for (const w of na) if (allowed(v, w)) cands.push({ c: err(v, pos[w * 3], pos[w * 3 + 1], pos[w * 3 + 2]), w });
    cands.sort((a, b) => a.c - b.c);
    let w = -1;
    for (const k of cands) {
      if (k.c > limit) break;
      if (valid(v, k.w)) {
        w = k.w;
        break;
      }
    }
    if (w < 0) continue; // (stuck until a neighbour changes)
    // collapse v onto w
    touched.clear();
    for (const t of vf[v]) {
      const a = I[t * 3], b = I[t * 3 + 1], cc = I[t * 3 + 2];
      if (a === w || b === w || cc === w) {
        alive[t] = 0;
        triangles--;
        for (const x of [a, b, cc]) {
          if (x === v) continue;
          const l = vf[x];
          const p = l.indexOf(t);
          if (p >= 0) l.splice(p, 1);
          touched.add(x);
        }
      } else {
        for (let j = 0; j < 3; j++) if (I[t * 3 + j] === v) I[t * 3 + j] = w;
        vf[w].push(t);
        for (const x of [a, b, cc]) if (x !== v) touched.add(x);
      }
    }
    vf[v] = [];
    for (let k = 0; k < 10; k++) Q[w * 10 + k] += Q[v * 10 + k];
    // the neighbourhood's costs again
    for (const x of touched) {
      if (!removable(x)) continue;
      stamp[x]++;
      const b = best(x);
      if (b && b.c <= limit) heap.push(b.c, x, stamp[x]);
    }
  }
  const out: number[] = [];
  for (let t = 0; t < nt; t++) if (alive[t]) out.push(I[t * 3], I[t * 3 + 1], I[t * 3 + 2]);
  return Uint32Array.from(out);
}

function cross3(a: number[], b: number[], c: number[]): [number, number, number] {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Drop the vertices no triangle uses (returns new arrays). */
export function compact(pos: Float32Array, idx: Uint32Array, tag: Uint8Array): { pos: Float32Array; idx: Uint32Array; tag: Uint8Array } {
  const nv = pos.length / 3;
  const map = new Int32Array(nv).fill(-1);
  let n = 0;
  for (let i = 0; i < idx.length; i++) if (map[idx[i]] < 0) map[idx[i]] = n++;
  const P = new Float32Array(n * 3), T = new Uint8Array(n);
  for (let v = 0; v < nv; v++) {
    const m = map[v];
    if (m < 0) continue;
    P[m * 3] = pos[v * 3];
    P[m * 3 + 1] = pos[v * 3 + 1];
    P[m * 3 + 2] = pos[v * 3 + 2];
    T[m] = tag[v];
  }
  const I = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) I[i] = map[idx[i]];
  return { pos: P, idx: I, tag: T };
}
