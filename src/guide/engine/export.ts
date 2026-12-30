// The guide for printing: sleeve seats and bores widened by their offset (export only – the plan
// keeps the nominal sleeve), and the mesh made print-ready (watertight, every edge between exactly
// two triangles, facing opposite ways).
//
// The offset is ON THE DIAMETER everywhere: a seat of nominal Ø D is exported as Ø D + offset
// (its radius grows by offset / 2). The calibration piece uses the same meaning.

import type { GuideSpec } from './field';

/** Offsets (mm, on the diameter) by seat kind: `sleeve:<library id>` or `bore:<Ø>` for a custom tube's bore. */
export type SeatOffsets = Record<string, number>;

/** The kind of seat a bore is: its library sleeve, or a custom tube's bore of that Ø. */
export const seatKey = (sleeveId: string | null | undefined, inner: number) => (sleeveId ? `sleeve:${sleeveId}` : `bore:${+inner.toFixed(3)}`);

/** The largest offset allowed either way (mm, on the diameter). */
export const MAX_OFFSET = 0.5;

/** The spec with every bore of a kind widened (or narrowed) by that kind's offset on its diameter. */
export function withSeatOffsets(spec: GuideSpec, offsets: SeatOffsets): GuideSpec {
  return {
    ...spec,
    bores: spec.bores.map((b) => {
      const off = (b.key && offsets[b.key]) || 0;
      if (Math.abs(off) > MAX_OFFSET + 1e-9) throw new Error(`An offset of ${off} mm is outside ±${MAX_OFFSET} mm.`);
      return { ...b, r: b.r + off / 2 };
    }),
  };
}

export interface EdgeCheck {
  /** edges with one triangle (holes) */
  open: number;
  /** edges with more than two triangles */
  nonManifold: number;
  /** edges whose two triangles run the same way along it (flipped neighbours) */
  misoriented: number;
}

/** Edges of an indexed mesh: open, non-manifold, or between triangles facing opposite ways. */
export function checkEdges(idx: ArrayLike<number>): EdgeCheck {
  const m = new Map<number, number>(); // key: undirected edge; value: count of a<b uses, count of a>b uses
  const nt = idx.length / 3;
  let maxV = 0;
  for (let i = 0; i < idx.length; i++) if (idx[i] > maxV) maxV = idx[i];
  const N = maxV + 1;
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      const a = idx[t * 3 + k], b = idx[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * N + b : b * N + a;
      // low 16 bits: forward uses, high: backward
      m.set(key, (m.get(key) ?? 0) + (a < b ? 1 : 65536));
    }
  let open = 0, nonManifold = 0, misoriented = 0;
  for (const c of m.values()) {
    const f = c & 0xffff, r = c >>> 16;
    if (f + r === 1) open++;
    else if (f + r > 2) nonManifold++;
    else if (f !== 1) misoriented++;
  }
  return { open, nonManifold, misoriented };
}

/** Vertices closer than this (mm) are one in the printed file, or are moved this far apart. */
export const WELD_MM = 0.001;

/**
 * Print-ready, in the file's coordinates. The mesher's snapping leaves some vertices on one point or
 * a float's width apart; a program reading the STL joins vertices on the same point, which could
 * pinch the surface. So, in the guide's own coordinates:
 *   1. every edge shorter than `weldMm` is collapsed – only where that keeps the surface a surface
 *      (the edge's ends share no neighbours but the corners of its two triangles: the link condition);
 *   2. triangles that became degenerate, and pairs on the same three corners facing apart, go;
 *   3. vertices still closer than `weldMm` (on two sheets that touch) are moved `weldMm` apart, each
 *      towards the middle of its own ring – far less than a printer can show;
 * then every vertex is moved by `affine` (3 × 4, row-major; null: kept) and rounded to float32 (each
 * triangle's order reversed when the affine mirrors). The check is made as a reader sees the file:
 * vertices on the same point joined.
 */
export function printReady(src: Float32Array, idx: Uint32Array, affine: number[] | null = null, weldMm = WELD_MM): { pos: Float32Array; idx: Uint32Array; check: EdgeCheck } {
  const nv = src.length / 3;
  const P = Float64Array.from(src);
  const nt = idx.length / 3;
  const T = Uint32Array.from(idx);
  const alive = new Uint8Array(nt).fill(1);
  // the triangles at each vertex (compressed rows)
  const start = new Int32Array(nv + 1);
  for (let i = 0; i < T.length; i++) start[T[i] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv);
  const at = new Int32Array(T.length);
  for (let i = 0; i < T.length; i++) at[fill[T[i]]++] = (i / 3) | 0;
  // collapsed vertices: each points at the one it became; a kept vertex lists those it took in
  const rep = new Int32Array(nv);
  for (let v = 0; v < nv; v++) rep[v] = v;
  const find = (v: number): number => {
    while (rep[v] !== v) v = rep[v] = rep[rep[v]];
    return v;
  };
  const members = new Map<number, number[]>();
  const trisOf = (u: number): number[] => {
    const out: number[] = [];
    for (const m of members.get(u) ?? [u]) for (let e = start[m]; e < start[m + 1]; e++) if (alive[at[e]]) out.push(at[e]);
    return out;
  };
  const d2 = (a: number, b: number) => (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2;
  const w2 = weldMm * weldMm;
  // 1. short edges
  const short: [number, number][] = [];
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
      if (a < b && d2(a, b) < w2) short.push([a, b]);
    }
  for (const [a0, b0] of short) {
    const u = find(a0), v = find(b0);
    if (u === v || d2(u, v) >= w2) continue;
    const tu = trisOf(u), tv = trisOf(v);
    const corners = (t: number) => [find(T[t * 3]), find(T[t * 3 + 1]), find(T[t * 3 + 2])];
    const shared: number[] = [], opp = new Set<number>();
    const nu = new Set<number>();
    for (const t of tu) {
      const c = corners(t);
      if (c.includes(v)) {
        shared.push(t);
        for (const x of c) if (x !== u && x !== v) opp.add(x);
      }
      for (const x of c) if (x !== u) nu.add(x);
    }
    if (shared.length !== 2 || opp.size !== 2) continue;
    let ok = true;
    for (const t of tv) for (const x of corners(t)) if (x !== v && x !== u && nu.has(x) && !opp.has(x)) ok = false;
    if (!ok) continue;
    for (const t of shared) alive[t] = 0;
    rep[v] = u;
    members.set(u, [...(members.get(u) ?? [u]), ...(members.get(v) ?? [v])]);
    members.delete(v);
  }
  // 2. the triangles left, on the kept vertices
  let tris: number[] = [];
  for (let t = 0; t < nt; t++) {
    if (!alive[t]) continue;
    const a = find(T[t * 3]), b = find(T[t * 3 + 1]), c = find(T[t * 3 + 2]);
    if (a === b || b === c || a === c) continue;
    tris.push(a, b, c);
  }
  tris = dropFins(tris);
  // number the vertices in use
  const num = new Int32Array(nv).fill(-1);
  const used: number[] = [];
  for (const v of tris) if (num[v] < 0) (num[v] = used.length), used.push(v);
  const n = used.length;
  const Q = new Float64Array(n * 3);
  used.forEach((v, i) => Q.set([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], i * 3));
  const F = Uint32Array.from(tris.map((v) => num[v]));
  // 3. vertices still too close: apart, each towards the middle of its ring
  for (let pass = 0; pass < 4; pass++) {
    const close = closePairs(Q, weldMm);
    if (!close.size) break;
    const ring = new Float64Array(n * 3), cnt = new Int32Array(n);
    for (let t = 0; t < F.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const v = F[t + k];
        if (!close.has(v)) continue;
        for (let j = 0; j < 3; j++) {
          ring[v * 3 + j] += (Q[F[t] * 3 + j] + Q[F[t + 1] * 3 + j] + Q[F[t + 2] * 3 + j]) / 3;
        }
        cnt[v]++;
      }
    for (const v of close) {
      if (!cnt[v]) continue;
      const dx = ring[v * 3] / cnt[v] - Q[v * 3], dy = ring[v * 3 + 1] / cnt[v] - Q[v * 3 + 1], dz = ring[v * 3 + 2] / cnt[v] - Q[v * 3 + 2];
      const l = Math.hypot(dx, dy, dz);
      if (l > 0) (Q[v * 3] += (dx / l) * weldMm), (Q[v * 3 + 1] += (dy / l) * weldMm), (Q[v * 3 + 2] += (dz / l) * weldMm);
    }
  }
  // the file's coordinates
  const pos = new Float32Array(n * 3);
  const m = affine;
  for (let i = 0; i < n; i++) {
    const x = Q[i * 3], y = Q[i * 3 + 1], z = Q[i * 3 + 2];
    if (m) {
      pos[i * 3] = m[0] * x + m[1] * y + m[2] * z + m[3];
      pos[i * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      pos[i * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    } else pos.set([x, y, z], i * 3);
  }
  const flip = !!m && m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]) < 0;
  if (flip)
    for (let t = 0; t < F.length; t += 3) {
      const x = F[t + 1];
      F[t + 1] = F[t + 2];
      F[t + 2] = x;
    }
  // as a reader sees it: vertices on one point joined
  const seen = new Map<string, number>();
  const join = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
    const j = seen.get(k);
    join[i] = j ?? i;
    if (j === undefined) seen.set(k, i);
  }
  return { pos, idx: F, check: checkEdges(F.map((v) => join[v])) };
}

/** Pairs of triangles on the same three corners facing apart (fins) dropped. */
function dropFins(tris: number[]): number[] {
  const byFace = new Map<string, number[]>();
  for (let t = 0; t < tris.length; t += 3) {
    const k = [tris[t], tris[t + 1], tris[t + 2]].sort((x, y) => x - y).join(',');
    const l = byFace.get(k);
    if (l) l.push(t);
    else byFace.set(k, [t]);
  }
  const drop = new Set<number>();
  for (const l of byFace.values()) if (l.length === 2) (drop.add(l[0]), drop.add(l[1]));
  if (!drop.size) return tris;
  const keep: number[] = [];
  for (let t = 0; t < tris.length; t += 3) if (!drop.has(t)) keep.push(tris[t], tris[t + 1], tris[t + 2]);
  return keep;
}

/** Vertices with another closer than `r`. */
function closePairs(Q: Float64Array, r: number): Set<number> {
  const cells = new Map<string, number[]>();
  const out = new Set<number>();
  const n = Q.length / 3;
  for (let v = 0; v < n; v++) {
    const cx = Math.floor(Q[v * 3] / r), cy = Math.floor(Q[v * 3 + 1] / r), cz = Math.floor(Q[v * 3 + 2] / r);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const w of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? [])
            if (Math.hypot(Q[v * 3] - Q[w * 3], Q[v * 3 + 1] - Q[w * 3 + 1], Q[v * 3 + 2] - Q[w * 3 + 2]) < r) (out.add(v), out.add(w));
    const k = `${cx},${cy},${cz}`;
    const l = cells.get(k);
    if (l) l.push(v);
    else cells.set(k, [v]);
  }
  return out;
}

/** Indexed mesh → triangle soup (for STL). */
export function soupOf(pos: Float32Array, idx: Uint32Array): Float32Array {
  const t = new Float32Array(idx.length * 3);
  for (let i = 0; i < idx.length; i++) {
    t[i * 3] = pos[idx[i] * 3];
    t[i * 3 + 1] = pos[idx[i] * 3 + 1];
    t[i * 3 + 2] = pos[idx[i] * 3 + 2];
  }
  return t;
}

/** How an offset reads: "+0.05", "-0.10", "0.00". */
export const offsetText = (o: number) => (Math.abs(o) < 5e-4 ? '0.00' : `${o > 0 ? '+' : '-'}${Math.abs(o).toFixed(2)}`);
