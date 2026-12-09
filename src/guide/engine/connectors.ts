// A frame guide's connectors: wide, flat bars along the dental arch.
//
// The housings (a tube's or a pin's) and the contact surfaces are put in order along the arch, and
// every one is joined to its neighbours on both sides – so a housing between two others is held
// from both sides, and the frame follows the arch round, never across the tongue space or the palate.
// A bar's way from one to the next runs along the arch (its distance across the arch going smoothly
// from the one's to the other's), resting on the model: its underside on the highest point of the
// passive model under it, so it lies on the teeth and drapes down onto the gum where there are none.
// Bars the person adds (a cross-arch bar) are draped the same way through the points clicked.
//
// Everything here is in the path frame: (u, v) across the path of insertion, w along it.

import { Arch, archAt, archProject } from './arch';
import { NONE, Terrain, terrainAt } from './terrain';

export interface FrameNode {
  kind: 'housing' | 'contact';
  /** index among its kind */
  index: number;
  u: number;
  v: number;
  /** where it lies along the arch and across it */
  s: number;
  d: number;
}

export interface Connector {
  /** the nodes it joins (indices into the node list), or −1 for a bar the person drew */
  from: number;
  to: number;
  /** centreline (u, v, w), every ~0.5 mm */
  pts: [number, number, number][];
}

/** The highest point of the terrain within r of (u, v) (NONE: no model there). */
export function highestNear(T: Terrain, u: number, v: number, r: number): number {
  let m = NONE;
  const n = Math.max(1, Math.ceil(r / T.h));
  for (let j = -n; j <= n; j++)
    for (let i = -n; i <= n; i++) {
      const du = (i / n) * r, dv = (j / n) * r;
      if (du * du + dv * dv > r * r + 1e-9) continue;
      const t = terrainAt(T, u + du, v + dv);
      if (t !== NONE && t > m) m = t;
    }
  return m;
}

/**
 * Drape a (u, v) path over the passive model: each point's centre at the highest point of the
 * model under the bar's footprint plus half the bar's height, smoothed along the path (never
 * lowered, so it stays on the model). Points with no model under them take their neighbours' height.
 */
export function drape(path: [number, number][], Hp: Terrain, width: number, height: number): [number, number, number][] {
  const n = path.length;
  const w = new Float64Array(n);
  const has = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = highestNear(Hp, path[i][0], path[i][1], width / 2);
    if (t !== NONE) (w[i] = t + height / 2), (has[i] = 1);
  }
  // no model under a point: the height between its neighbours that have
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (!has[i]) continue;
    if (last < 0) for (let k = 0; k < i; k++) w[k] = w[i];
    else for (let k = last + 1; k < i; k++) w[k] = w[last] + ((w[i] - w[last]) * (k - last)) / (i - last);
    last = i;
  }
  if (last < 0) return [];
  for (let k = last + 1; k < n; k++) w[k] = w[last];
  // its bends rounded (no kinks where it leaves a tooth or drops to the gum), never below where it
  // rests: rolled over from above by a disc (rounds the bends that rise), then from below (fills the
  // ones that dip) – the profile is a closing of an opening's complement, always ≥ the rest height
  const along = new Float64Array(n);
  for (let i = 1; i < n; i++) along[i] = along[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  const R = 1.25;
  const roll = (src: Float64Array, up: 1 | -1) => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let best = up > 0 ? -Infinity : Infinity;
      for (let k = i; k >= 0 && along[i] - along[k] <= R; k--) {
        const v = src[k] + up * Math.sqrt(R * R - (along[i] - along[k]) ** 2);
        best = up > 0 ? Math.max(best, v) : Math.min(best, v);
      }
      for (let k = i + 1; k < n && along[k] - along[i] <= R; k++) {
        const v = src[k] + up * Math.sqrt(R * R - (along[k] - along[i]) ** 2);
        best = up > 0 ? Math.max(best, v) : Math.min(best, v);
      }
      out[i] = best;
    }
    return out;
  };
  const rounded = roll(w, 1).map((x) => x - R);
  const closed = roll(roll(rounded, 1), -1);
  for (let i = 0; i < n; i++) w[i] = Math.max(w[i], closed[i]);
  return path.map((p, i) => [p[0], p[1], w[i]]);
}

/** The (u, v) way along the arch from a to b: arc length and distance across going smoothly from a's to b's. */
export function alongArch(arch: Arch, a: { s: number; d: number; u: number; v: number }, b: { s: number; d: number; u: number; v: number }, step = 0.5): [number, number][] {
  const n = Math.max(2, Math.ceil(Math.abs(b.s - a.s) / step) + 1);
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1);
    const e = f * f * (3 - 2 * f); // (smooth start and end)
    const s = a.s + (b.s - a.s) * f;
    const d = a.d + (b.d - a.d) * e;
    const q = archAt(arch, s);
    out.push([q.p[0] + q.n[0] * d, q.p[1] + q.n[1] * d]);
  }
  // exactly from a to b (the arch's ends are extended straight: a node beyond them is reached too)
  out[0] = [a.u, a.v];
  out[n - 1] = [b.u, b.v];
  return out;
}

/** A straight (u, v) way from a to b, every `step` mm. */
export function straight(a: [number, number], b: [number, number], step = 0.5): [number, number][] {
  const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step) + 1);
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / (n - 1), a[1] + ((b[1] - a[1]) * k) / (n - 1)]);
  return out;
}

/** Put the nodes in order along the arch (their s and d filled in). */
export function orderAlongArch(arch: Arch, nodes: Omit<FrameNode, 's' | 'd'>[]): FrameNode[] {
  return nodes
    .map((n) => ({ ...n, ...archProject(arch, n.u, n.v) }))
    .sort((a, b) => a.s - b.s);
}

/**
 * The frame's connectors: every node joined to the next along the arch, by a flat bar draped over
 * the passive model. Nodes closer than `near` along the arch to the next and overlapping need none.
 */
export function frameConnectors(arch: Arch, nodes: FrameNode[], Hp: Terrain, width: number, height: number): Connector[] {
  const out: Connector[] = [];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i], b = nodes[i + 1];
    const path = alongArch(arch, a, b);
    out.push({ from: i, to: i + 1, pts: drape(path, Hp, width, height) });
  }
  return out;
}

/** A bar the person draws through points (u, v), draped over the model. */
export function drawnBar(pts: [number, number][], Hp: Terrain, width: number, height: number): Connector {
  const path: [number, number][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const seg = straight(pts[i], pts[i + 1]);
    path.push(...(i ? seg.slice(1) : seg));
  }
  return { from: -1, to: -1, pts: drape(path.length ? path : pts, Hp, width, height) };
}
