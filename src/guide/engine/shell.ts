// The shell guide's margin: a closed line on the passive model, kept as (u, v) across the path. A
// first margin is suggested around the tubes (their convex hull, widened); the person edits it. The
// tubes stand above the shell: each is carried down to it by a support.

import { type Vec3 } from '../../math';
import type { BarSpec, CylSpec } from './field';
import { NONE, PathFrame, Terrain, terrainAt, toFrame } from './terrain';

/**
 * A support under each tube: a column of the tube's outer Ø along its axis, from inside the tube down
 * to just under the passive model (which then cuts it to fit) – none where the tube already stands on
 * the model, or where the model is more than 15 mm below it.
 */
export function tubeSupports(tubes: CylSpec[], fr: PathFrame, Hp: Terrain): BarSpec[] {
  const out: BarSpec[] = [];
  const at = (t: CylSpec, s: number): Vec3 => [t.a[0] + t.d[0] * s, t.a[1] + t.d[1] * s, t.a[2] + t.d[2] * s];
  for (const t of tubes)
    for (let s = 0; s <= 15; s += 0.2) {
      const q = toFrame(fr, at(t, -s));
      const H = terrainAt(Hp, q[0], q[1]);
      if (H !== NONE && q[2] <= H) {
        if (s > 0.05) out.push({ pts: [at(t, Math.min(t.h / 2, t.r)), at(t, -(s + 0.5))], r: t.r });
        break;
      }
    }
  return out;
}

/** The convex hull of points (counter-clockwise; Andrew's monotone chain). */
export function convexHull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * A margin around points: their convex hull widened by `pad` (the hull swept by a disc), as `n`
 * points – every point lies at least `pad` inside it.
 */
export function marginAround(pts: [number, number][], pad: number, n = 48): [number, number][] {
  if (!pts.length) return [];
  const hull = convexHull(pts);
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n;
    const dx = Math.cos(a), dy = Math.sin(a);
    // the hull's support point in this direction, moved out by pad
    let best = hull[0], bv = -Infinity;
    for (const q of hull) {
      const v = q[0] * dx + q[1] * dy;
      if (v > bv) (bv = v), (best = q);
    }
    out.push([best[0] + pad * dx, best[1] + pad * dy]);
  }
  return out;
}
