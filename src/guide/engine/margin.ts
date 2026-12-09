// A shell guide's suggested margin: it follows the teeth. Along the arch, on the buccal and on the
// lingual side, it lies where the model falls to a set height below the cusps; it covers a chosen
// number of teeth on each side of the implants (or the whole arch). Over an edentulous space it keeps
// the width it has on the teeth either side, so the shell bridges the space. The line between two of
// its points is straight across the path of insertion and lies on the model (its height is the
// model's there): it never runs through the air.

import { Arch, archAt, archProject } from './arch';
import { NONE, Terrain, terrainAt } from './terrain';
import type { TeethMap } from './teeth';

export interface MarginOptions {
  /** how far below the cusps the margin lies (mm) */
  below: number;
  /** teeth covered on each side beyond the outermost implants; 'all': the whole arch */
  teeth: number | 'all';
  /** the implants' and pins' positions (u, v): the margin covers them */
  sites: [number, number][];
  /** how far round each site the margin stays at least (mm; default 5: a housing's radius and about 1.5 mm of shell) */
  clear?: number;
}

/** The teeth along the arch: where each lies (s), how far along it its top reaches, its top. */
function teethAlong(arch: Arch, T: Terrain, m: TeethMap) {
  return m.teeth
    .map((t) => {
      // its extent along the arch: its nodes within 3 mm of its top
      let s0 = Infinity, s1 = -Infinity;
      for (let o = 0; o < m.label.length; o++) {
        if (m.label[o] !== t.label || T.H[o] < t.top - 3) continue;
        const p = archProject(arch, T.u0 + (o % T.nu) * T.h, T.v0 + Math.floor(o / T.nu) * T.h);
        s0 = Math.min(s0, p.s);
        s1 = Math.max(s1, p.s);
      }
      return { s: archProject(arch, t.u, t.v).s, s0, s1, top: t.top };
    })
    .filter((t) => Number.isFinite(t.s0))
    .sort((a, b) => a.s - b.s);
}

/**
 * The suggested margin: a closed polygon (u, v), its points about `spacing` apart (buccal side along
 * the arch, then the lingual side back). Null when there is nothing to cover.
 */
/** A margin's point: (u, v) across the path and w, its height on the model – the level the shell's border keeps there. */
export type MarginPoint = [number, number, number];

export function suggestMargin(arch: Arch, T: Terrain, m: TeethMap, o: MarginOptions, spacing = 2.5): MarginPoint[] | null {
  const teeth = teethAlong(arch, T, m);
  // the arch's span with model on it
  let sLo = Infinity, sHi = -Infinity;
  for (let s = 0; s <= arch.len; s += 0.5) {
    const q = archAt(arch, s);
    if (terrainAt(T, q.p[0], q.p[1]) !== NONE) (sLo = Math.min(sLo, s)), (sHi = Math.max(sHi, s));
  }
  if (!Number.isFinite(sLo)) return null;
  let s0: number, s1: number;
  if (o.teeth === 'all' || !o.sites.length) {
    s0 = sLo + 0.5;
    s1 = sHi - 0.5;
  } else {
    const ss = o.sites.map(([u, v]) => archProject(arch, u, v).s);
    const lo = Math.min(...ss), hi = Math.max(...ss);
    const before = teeth.filter((t) => t.s < lo).reverse();
    const after = teeth.filter((t) => t.s > hi);
    const n = Math.max(0, Math.round(o.teeth));
    // just beyond the n-th tooth (half way into the gap to the next one); at least 4 mm beyond the sites
    const edge = (list: typeof teeth, dir: -1 | 1, from: number) => {
      if (!n) return from + dir * 4;
      // (fewer teeth that side – the end of the arch: across the last one's top, 1 mm short of its
      // far side, so the shell ends on it rather than hooding it down to the gum)
      if (list.length < n) return list.length ? (dir < 0 ? list[list.length - 1].s0 + 1 : list[list.length - 1].s1 - 1) : from + dir * 4;
      const t = list[n - 1];
      const next = list[n];
      const outer = dir < 0 ? t.s0 : t.s1;
      if (!next) return outer - dir * 1;
      const beyond = dir < 0 ? next.s1 : next.s0;
      return dir < 0 ? Math.max(sLo + 0.5, (outer + beyond) / 2) : Math.min(sHi - 0.5, (outer + beyond) / 2);
    };
    s0 = edge(before, -1, lo);
    s1 = edge(after, 1, hi);
  }
  if (s1 - s0 < 2) return null;
  // the cusp height along the arch: the tooth's top over a tooth, in between interpolated
  const topAt = (s: number) => {
    if (!teeth.length) return NONE;
    const k = teeth.findIndex((t) => t.s >= s);
    if (k === 0) return teeth[0].top;
    if (k < 0) return teeth[teeth.length - 1].top;
    const a = teeth[k - 1], b = teeth[k];
    return a.top + ((b.top - a.top) * (s - a.s)) / (b.s - a.s);
  };
  // per arch position: how far out (buccal, lingual) the model stays above the margin's level
  const step = 0.5;
  const n = Math.max(2, Math.round((s1 - s0) / step) + 1);
  const db = new Float64Array(n).fill(NaN), dl = new Float64Array(n).fill(NaN);
  const reach = new Float64Array(n * 2); // how far the model goes (a margin must stay on it)
  for (let k = 0; k < n; k++) {
    const s = s0 + ((s1 - s0) * k) / (n - 1);
    const q = archAt(arch, s);
    const top = topAt(s);
    const level = top === NONE ? NONE : top - o.below;
    // the crest across the arch: the highest point within 5 mm of the arch line
    let c = 0, cH = -Infinity;
    for (let d = -5; d <= 5; d += 0.1) {
      const H = terrainAt(T, q.p[0] + q.n[0] * d, q.p[1] + q.n[1] * d);
      if (H !== NONE && H > cH) (cH = H), (c = d);
    }
    if (cH === -Infinity) continue;
    for (const dir of [1, -1]) {
      let out = NaN, last = c;
      for (let d = c; Math.abs(d - c) < 16; d += dir * 0.1) {
        const H = terrainAt(T, q.p[0] + q.n[0] * d, q.p[1] + q.n[1] * d);
        if (H === NONE) break;
        last = d; // (how far the model goes: the margin stays on it)
        if (level !== NONE && H < level && Number.isNaN(out)) out = d;
      }
      reach[k * 2 + (dir > 0 ? 0 : 1)] = last - dir * 0.3;
      // (the crest itself below the level: an edentulous space – its width comes from the teeth either side)
      if (Number.isFinite(out) && Math.abs(out - c) > 0.3) (dir > 0 ? db : dl)[k] = out;
    }
  }
  const fill = (a: Float64Array) => {
    let last = -1;
    for (let k = 0; k < n; k++) {
      if (Number.isNaN(a[k])) continue;
      if (last < 0) for (let j = 0; j < k; j++) a[j] = a[k];
      else for (let j = last + 1; j < k; j++) a[j] = a[last] + ((a[k] - a[last]) * (j - last)) / (k - last);
      last = k;
    }
    if (last < 0) return false;
    for (let j = last + 1; j < n; j++) a[j] = a[last];
    return true;
  };
  if (!fill(db) || !fill(dl)) return null;
  // round each site: at least `clear` either side across the arch, easing off along it over 4 mm (over
  // an edentulous space the teeth either side would give a narrow strip: the housing is wider)
  const clear = o.clear ?? 5;
  const sites = o.sites.map(([u, v]) => archProject(arch, u, v));
  const widen = () => {
    for (let k = 0; k < n; k++) {
      const s = s0 + ((s1 - s0) * k) / (n - 1);
      for (const q of sites) {
        const ds = Math.abs(s - q.s);
        if (ds >= clear + 4) continue;
        const f = ds <= clear ? 1 : 0.5 * (1 + Math.cos((Math.PI * (ds - clear)) / 4));
        const half = clear * f;
        db[k] = Math.max(db[k], q.d + half);
        dl[k] = Math.min(dl[k], q.d - half);
      }
    }
  };
  widen();
  // smoothed along the arch (a margin without kinks), kept on the model
  const smooth = (a: Float64Array, side: 0 | 1) => {
    for (let pass = 0; pass < 4; pass++) {
      const src = Float64Array.from(a);
      for (let k = 0; k < n; k++) {
        let s = 0, c = 0;
        for (let j = Math.max(0, k - 4); j <= Math.min(n - 1, k + 4); j++) (s += src[j]), c++;
        a[k] = s / c;
      }
    }
    for (let k = 0; k < n; k++) {
      const r = reach[k * 2 + side];
      a[k] = side === 0 ? Math.min(a[k], r) : Math.max(a[k], r);
    }
  };
  smooth(db, 0);
  smooth(dl, 1);
  widen();
  for (let k = 0; k < n; k++) (db[k] = Math.min(db[k], reach[k * 2])), (dl[k] = Math.max(dl[k], reach[k * 2 + 1]));
  const every = Math.max(1, Math.round(spacing / step));
  // each point on the model where it crosses the margin's level (on a tooth's side, the blocked-out
  // wall included), searched within 1.5 mm across the arch; where the model there is all below
  // the level (an edentulous space), the model's own height
  const point = (k: number, d: number, dir: 1 | -1): MarginPoint => {
    const s = s0 + ((s1 - s0) * k) / (n - 1);
    const q = archAt(arch, s);
    const at = (x: number) => terrainAt(T, q.p[0] + q.n[0] * x, q.p[1] + q.n[1] * x);
    const top = topAt(s);
    const L = top === NONE ? NONE : top - o.below;
    let best = d, w = at(d);
    if (L !== NONE) {
      let found = Infinity;
      for (let e = -1.5; e <= 1.5; e += 0.05) {
        const a = at(d + e), b = at(d + e + dir * 0.05);
        if (a === NONE || b === NONE || (a - L) * (b - L) > 0 || a === b) continue;
        const x = d + e + (dir * 0.05 * (a - L)) / (a - b);
        if (Math.abs(x - d) < Math.abs(found - d)) found = x;
      }
      if (Number.isFinite(found)) (best = found), (w = L);
    }
    return [q.p[0] + q.n[0] * best, q.p[1] + q.n[1] * best, w];
  };
  const poly: MarginPoint[] = [];
  for (let k = 0; k < n; k += every) poly.push(point(k, db[k], 1));
  if ((n - 1) % every) poly.push(point(n - 1, db[n - 1], 1));
  const back: MarginPoint[] = [];
  for (let k = 0; k < n; k += every) back.push(point(k, dl[k], -1));
  if ((n - 1) % every) back.push(point(n - 1, dl[n - 1], -1));
  poly.push(...back.reverse());
  return poly;
}

/** The line of a margin on the model: its (u, v, w) points every `step` mm (w the model's height there). */
export function marginLine(poly: readonly (readonly number[])[], T: Terrain, step = 0.25): { pts: [number, number, number][]; off: number } {
  const pts: [number, number, number][] = [];
  let off = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) {
      const u = a[0] + ((b[0] - a[0]) * k) / n, v = a[1] + ((b[1] - a[1]) * k) / n;
      const H = terrainAt(T, u, v);
      if (H === NONE) off++;
      pts.push([u, v, H]);
    }
  }
  return { pts, off };
}
