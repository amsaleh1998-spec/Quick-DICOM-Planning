// The teeth on the model, seen along the path of insertion, and what is made of them: the contact
// surface a click on a tooth gives, an inspection window over a tooth.
//
// The blocked-out model is a terrain w = H(u, v) (terrain.ts). A tooth is a hill on it: its cusps are
// its peaks, the gaps to the neighbouring teeth valleys that go down to the gum. The terrain is cut
// into hills by sweeping it from the top down, joining nodes to the hills they touch (union-find);
// where two hills meet, they are one tooth when the lower one's peak stands less than `persistence`
// above the meeting point (cusps around a fossa), two teeth when it stands higher (a gap).
//
// A contact surface covers a tooth's top down to a depth below its highest cusp. On the blocked-out
// terrain, the part of the tooth below its widest point along the path is a vertical wall that
// takes up no area across the path – so a region of the terrain never reaches below the widest
// point, and the guide built over it (with its floor clamped at the region's edge, see field.ts)
// does not either.

import { NONE, Terrain } from './terrain';

export interface ToothInfo {
  /** the label of its nodes */
  label: number;
  /** its highest point: node, (u, v), height */
  peak: number;
  u: number;
  v: number;
  top: number;
  /** nodes within 2 mm of its top (its occlusal surface) */
  occlusal: number;
}

export interface TeethMap {
  /** per terrain node: its hill's label (−1: no model) */
  label: Int32Array;
  /** per label: its peak's height and node */
  peakH: Float32Array;
  peakNode: Int32Array;
  /** the hills that are teeth (rising well above the gum) */
  teeth: ToothInfo[];
}

/** Cut the terrain into teeth (see above). */
export function segmentTeeth(T: Terrain, persistence = 1.8): TeethMap {
  const { nu, nv, H, h, u0, v0 } = T;
  const N = nu * nv;
  const order: number[] = [];
  for (let o = 0; o < N; o++) if (H[o] !== NONE) order.push(o);
  order.sort((a, b) => H[b] - H[a]);
  const parent = new Int32Array(N).fill(-1);
  const peak = new Float32Array(N);
  const peakAt = new Int32Array(N);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const roots: number[] = [];
  for (const o of order) {
    const i = o % nu, j = (o - i) / nu;
    roots.length = 0;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
        const q = ii + jj * nu;
        if (parent[q] < 0) continue;
        const r = find(q);
        if (!roots.includes(r)) roots.push(r);
      }
    if (!roots.length) {
      parent[o] = o;
      peak[o] = H[o];
      peakAt[o] = o;
      continue;
    }
    roots.sort((a, b) => peak[b] - peak[a]);
    const r0 = roots[0];
    parent[o] = r0;
    for (let k = 1; k < roots.length; k++) if (peak[roots[k]] - H[o] < persistence) parent[roots[k]] = r0;
  }
  const label = new Int32Array(N).fill(-1);
  const ids = new Map<number, number>();
  const peakH: number[] = [], peakNode: number[] = [];
  for (const o of order) {
    const r = find(o);
    let id = ids.get(r);
    if (id === undefined) {
      id = peakH.length;
      ids.set(r, id);
      peakH.push(peak[r]);
      peakNode.push(peakAt[r]);
    }
    label[o] = id;
  }
  // which hills are teeth: their top stands at least 3 mm above the model's lower part (the gum
  // round them), and their occlusal surface is a tooth's size
  const lowH: number[] = [];
  for (const o of order) lowH.push(H[o]);
  const low = lowH.length ? lowH[Math.floor(lowH.length * 0.7)] : 0;
  const occl = new Int32Array(peakH.length);
  for (const o of order) if (H[o] >= peakH[label[o]] - 2) occl[label[o]]++;
  const teeth: ToothInfo[] = [];
  const area = h * h;
  peakH.forEach((top, l) => {
    if (top - low < 3 || occl[l] * area < 4 || occl[l] * area > 150) return;
    const p = peakNode[l];
    teeth.push({ label: l, peak: p, u: u0 + (p % nu) * h, v: v0 + Math.floor(p / nu) * h, top, occlusal: occl[l] });
  });
  return { label, peakH: Float32Array.from(peakH), peakNode: Int32Array.from(peakNode), teeth };
}

/** The node nearest (u, v). */
export function nodeAt(T: Terrain, u: number, v: number): number {
  const i = Math.round((u - T.u0) / T.h), j = Math.round((v - T.v0) / T.h);
  if (i < 0 || j < 0 || i >= T.nu || j >= T.nv) return -1;
  return i + j * T.nu;
}

/** The tooth under (u, v) (within 1 mm): its info, or null (the gum, no model). */
export function toothAt(T: Terrain, m: TeethMap, u: number, v: number): ToothInfo | null {
  const R = Math.ceil(1 / T.h);
  const i0 = Math.round((u - T.u0) / T.h), j0 = Math.round((v - T.v0) / T.h);
  let best: ToothInfo | null = null, bd = Infinity;
  for (let dj = -R; dj <= R; dj++)
    for (let di = -R; di <= R; di++) {
      const i = i0 + di, j = j0 + dj;
      if (i < 0 || j < 0 || i >= T.nu || j >= T.nv) continue;
      const l = m.label[i + j * T.nu];
      const t = l >= 0 ? m.teeth.find((x) => x.label === l) : undefined;
      if (t && di * di + dj * dj < bd) (bd = di * di + dj * dj), (best = t);
    }
  return best;
}

/**
 * The nodes of a tooth's top: its nodes no more than `depth` below its highest cusp, joined to the
 * cusp, with the holes in it (a fossa deeper than the depth) filled.
 */
export function toothTop(T: Terrain, m: TeethMap, t: ToothInfo, depth: number): Uint8Array {
  const { nu, nv, H } = T;
  const N = nu * nv;
  const level = t.top - depth;
  const inside = (o: number) => m.label[o] === t.label && H[o] >= level;
  const mask = new Uint8Array(N);
  const stack = [t.peak];
  mask[t.peak] = 1;
  let i0 = nu, i1 = 0, j0 = nv, j1 = 0;
  while (stack.length) {
    const o = stack.pop()!;
    const i = o % nu, j = (o - i) / nu;
    i0 = Math.min(i0, i);
    i1 = Math.max(i1, i);
    j0 = Math.min(j0, j);
    j1 = Math.max(j1, j);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
      const q = ii + jj * nu;
      if (!mask[q] && inside(q)) (mask[q] = 1), stack.push(q);
    }
  }
  // holes: what the outside cannot reach within the region's box (one node wider)
  i0 = Math.max(0, i0 - 1);
  j0 = Math.max(0, j0 - 1);
  i1 = Math.min(nu - 1, i1 + 1);
  j1 = Math.min(nv - 1, j1 + 1);
  const seen = new Uint8Array(N);
  const q: number[] = [];
  for (let i = i0; i <= i1; i++) for (const j of [j0, j1]) if (!mask[i + j * nu]) q.push(i + j * nu);
  for (let j = j0; j <= j1; j++) for (const i of [i0, i1]) if (!mask[i + j * nu]) q.push(i + j * nu);
  for (const o of q) seen[o] = 1;
  while (q.length) {
    const o = q.pop()!;
    const i = o % nu, j = (o - i) / nu;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + di, jj = j + dj;
      if (ii < i0 || jj < j0 || ii > i1 || jj > j1) continue;
      const p = ii + jj * nu;
      if (!seen[p] && !mask[p]) (seen[p] = 1), q.push(p);
    }
  }
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!seen[i + j * nu] && H[i + j * nu] !== NONE) mask[i + j * nu] = 1;
  return mask;
}

/** An inspection window over a tooth: its top (1.5 mm deep), shrunk by `inset` so a rim of the guide stays on the tooth. */
export function windowMask(T: Terrain, m: TeethMap, t: ToothInfo, inset = 0.8): Uint8Array {
  const top = toothTop(T, m, t, 1.5);
  const { nu, nv, h } = T;
  const R = Math.ceil(inset / h);
  const out = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (!top[i + j * nu]) continue;
      let all = true;
      for (let dj = -R; dj <= R && all; dj++)
        for (let di = -R; di <= R; di++) {
          if (di * di + dj * dj > R * R) continue;
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nu || jj >= nv || !top[ii + jj * nu]) {
            all = false;
            break;
          }
        }
      if (all) out[i + j * nu] = 1;
    }
  return out;
}
