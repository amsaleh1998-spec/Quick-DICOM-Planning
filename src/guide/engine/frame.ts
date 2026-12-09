// The frame guide's automatic parts: what the bars connect (tubes, pads on the teeth, soft-tissue
// areas), which pairs they connect (a minimum spanning tree: every part reached, the least bar), and
// each bar's way over the passive model (lifted so it rests on it, never runs through it).

import type { Vec3 } from '../../math';
import { NONE, PathFrame, Terrain, fromFrame, terrainAt, toFrame } from './terrain';
import { polygonDistance } from './field';

/** A part the bars connect: where a bar ends on it (world). */
export interface FrameNode {
  kind: 'tube' | 'pad' | 'area';
  /** index among the parts of its kind */
  index: number;
  p: Vec3;
}

/** The pairs of nodes a minimum spanning tree joins (Prim's, Euclidean). */
export function spanningTree(pts: Vec3[]): [number, number][] {
  const n = pts.length;
  if (n < 2) return [];
  const inTree = new Uint8Array(n);
  const best = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const out: [number, number][] = [];
  best[0] = 0;
  for (let step = 0; step < n; step++) {
    let k = -1;
    for (let i = 0; i < n; i++) if (!inTree[i] && (k < 0 || best[i] < best[k])) k = i;
    inTree[k] = 1;
    if (from[k] >= 0) out.push([from[k], k]);
    for (let i = 0; i < n; i++) {
      if (inTree[i]) continue;
      const d = Math.hypot(pts[i][0] - pts[k][0], pts[i][1] - pts[k][1], pts[i][2] - pts[k][2]);
      if (d < best[i]) (best[i] = d), (from[i] = k);
    }
  }
  return out;
}

/** The highest point of the passive model within `r` of (u, v) (NONE: none there). */
function highest(Hp: Terrain, u: number, v: number, r: number): number {
  let m = NONE;
  const n = Math.max(1, Math.ceil(r / Hp.h));
  for (let j = -n; j <= n; j++)
    for (let i = -n; i <= n; i++) {
      const du = (i / n) * r, dv = (j / n) * r;
      if (du * du + dv * dv > r * r + 1e-9) continue;
      const t = terrainAt(Hp, u + du, v + dv);
      if (t !== NONE && t > m) m = t;
    }
  return m;
}

/**
 * A bar from a to b over the passive model: the straight line, raised wherever the model comes
 * closer than the bar's radius under it (so it rests on it), then smoothed – its ends stay where
 * they are. A polyline of points about `step` apart (world).
 */
export function barOver(a: Vec3, b: Vec3, r: number, fr: PathFrame, Hp: Terrain, step = Hp.h): Vec3[] {
  const A = toFrame(fr, a), B = toFrame(fr, b);
  const L = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
  const n = Math.max(1, Math.ceil(L / step));
  const q: Vec3[] = [];
  const floor = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p: Vec3 = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t];
    const top = highest(Hp, p[0], p[1], r);
    floor[i] = top === NONE ? -Infinity : top + r;
    q.push(p);
  }
  const raise = () => {
    for (let i = 1; i < n; i++) if (q[i][2] < floor[i]) q[i][2] = floor[i];
  };
  raise();
  // smoothed (a bar has no kinks), raised again where smoothing took it down
  const span = Math.max(1, Math.round(1.5 / step));
  for (let pass = 0; pass < 3; pass++) {
    const w = q.map((p) => p[2]);
    for (let i = 1; i < n; i++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - span); k <= Math.min(n, i + span); k++) (s += w[k]), c++;
      q[i][2] = Math.max(w[i], s / c);
    }
    raise();
  }
  // fewer points where it runs straight (every ~0.5 mm is plenty for the field)
  const keep = Math.max(1, Math.round(0.5 / step));
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i += keep) out.push(fromFrame(fr, q[i][0], q[i][1], q[i][2]));
  if ((n % keep) !== 0) out.push(fromFrame(fr, q[n][0], q[n][1], q[n][2]));
  return out;
}

/** Where a bar ends on a pad: over its contact, halfway through the pad (world). */
export function padNode(c: Vec3, fr: PathFrame, Hp: Terrain, padThickness: number): Vec3 {
  const q = toFrame(fr, c);
  const T = terrainAt(Hp, q[0], q[1]);
  return fromFrame(fr, q[0], q[1], (T === NONE ? q[2] : T) + padThickness / 2);
}

/** Where a bar ends on a soft-tissue area: its centre (or its first corner when the centre is outside it). */
export function areaNode(poly: [number, number][], fr: PathFrame, Hp: Terrain, padThickness: number): Vec3 | null {
  if (poly.length < 3) return null;
  let u = 0, v = 0;
  for (const p of poly) (u += p[0]), (v += p[1]);
  u /= poly.length;
  v /= poly.length;
  if (polygonDistance(poly, u, v) > -0.5) [u, v] = poly[0];
  const T = terrainAt(Hp, u, v);
  if (T === NONE) return null;
  return fromFrame(fr, u, v, T + padThickness / 2);
}

/** The bars that join all the nodes, over the passive model. */
export function autoBars(nodes: FrameNode[], r: number, fr: PathFrame, Hp: Terrain): { from: number; to: number; pts: Vec3[] }[] {
  return spanningTree(nodes.map((n) => n.p)).map(([i, j]) => ({ from: i, to: j, pts: barOver(nodes[i].p, nodes[j].p, r, fr, Hp) }));
}
