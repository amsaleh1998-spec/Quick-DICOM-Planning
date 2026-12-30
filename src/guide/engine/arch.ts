// The dental arch across the path of insertion: a polyline in (u, v), measured along its length s,
// with a signed distance d across it (positive on the buccal side – away from the tongue space or
// the palate, which lie on the arch's concave side). Tubes, pins and contact surfaces are put in
// order along it, connectors run along it, a shell's suggested margin follows it. From the
// panoramic curve when there is one; otherwise from the model itself.

import { NONE, Terrain } from './terrain';

export interface Arch {
  /** points every ~0.5 mm */
  pts: [number, number][];
  /** arc length at each point */
  s: Float64Array;
  len: number;
  /** +1 when the left normal (−t_v, t_u) of the polyline's direction points buccally, else −1 */
  side: 1 | -1;
}

/** An arch through points (resampled every `step` mm, buccal side found from its curvature). */
export function makeArch(src: [number, number][], step = 0.5): Arch | null {
  const p = src.filter((q, i) => i === 0 || Math.hypot(q[0] - src[i - 1][0], q[1] - src[i - 1][1]) > 1e-6);
  if (p.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const len = cum[cum.length - 1];
  const n = Math.max(2, Math.ceil(len / step) + 1);
  const pts: [number, number][] = [];
  const s = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = (len * i) / (n - 1);
    while (k < p.length - 2 && cum[k + 1] < t) k++;
    const f = cum[k + 1] > cum[k] ? (t - cum[k]) / (cum[k + 1] - cum[k]) : 0;
    pts.push([p[k][0] + f * (p[k + 1][0] - p[k][0]), p[k][1] + f * (p[k + 1][1] - p[k][1])]);
    s[i] = t;
  }
  // the concave side: where the chord's midpoint lies from the arch's middle (a U-shaped arch bends
  // round its tongue space), else the side the polyline turns to
  const mid = pts[Math.floor(n / 2)], a = pts[0], b = pts[n - 1];
  const c: [number, number] = [(a[0] + b[0]) / 2 - mid[0], (a[1] + b[1]) / 2 - mid[1]];
  const m = Math.floor(n / 2);
  const t = [pts[Math.min(n - 1, m + 1)][0] - pts[Math.max(0, m - 1)][0], pts[Math.min(n - 1, m + 1)][1] - pts[Math.max(0, m - 1)][1]];
  const left = [-t[1], t[0]];
  let concave = left[0] * c[0] + left[1] * c[1];
  if (Math.abs(concave) < 1e-9) {
    let turn = 0;
    for (let i = 1; i + 1 < n; i++) turn += (pts[i][0] - pts[i - 1][0]) * (pts[i + 1][1] - pts[i][1]) - (pts[i][1] - pts[i - 1][1]) * (pts[i + 1][0] - pts[i][0]);
    concave = turn;
  }
  return { pts, s, len, side: concave > 0 ? -1 : 1 };
}

/** Position, unit direction and buccal normal at arc length s (clamped to the arch). */
export function archAt(a: Arch, s: number): { p: [number, number]; t: [number, number]; n: [number, number] } {
  const n = a.pts.length;
  const x = Math.max(0, Math.min(n - 1.000001, (s / a.len) * (n - 1)));
  const i = Math.floor(x), f = x - i;
  const p0 = a.pts[i], p1 = a.pts[i + 1];
  const tx = p1[0] - p0[0], ty = p1[1] - p0[1];
  const L = Math.hypot(tx, ty) || 1;
  const t: [number, number] = [tx / L, ty / L];
  return { p: [p0[0] + f * tx, p0[1] + f * ty], t, n: [-t[1] * a.side, t[0] * a.side] };
}

/** Where (u, v) lies along the arch (s) and across it (d, + buccal). Beyond the ends: along the end's direction. */
export function archProject(a: Arch, u: number, v: number): { s: number; d: number } {
  let best = Infinity, bs = 0, bd = 0;
  const n = a.pts.length;
  for (let i = 0; i + 1 < n; i++) {
    const p = a.pts[i], q = a.pts[i + 1];
    const ex = q[0] - p[0], ey = q[1] - p[1];
    const L2 = ex * ex + ey * ey;
    let t = L2 > 0 ? ((u - p[0]) * ex + (v - p[1]) * ey) / L2 : 0;
    if (i > 0) t = Math.max(0, t);
    if (i + 2 < n) t = Math.min(1, t);
    const dx = u - p[0] - t * ex, dy = v - p[1] - t * ey;
    const d2 = dx * dx + dy * dy;
    if (d2 < best) {
      best = d2;
      bs = a.s[i] + t * (a.s[i + 1] - a.s[i]);
      const L = Math.sqrt(L2) || 1;
      bd = ((-ey / L) * dx + (ex / L) * dy) * a.side;
    }
  }
  return { s: bs, d: bd };
}

/**
 * An arch from the model alone (no panoramic curve): the model's (u, v) nodes binned by their angle
 * round a centre on its concave side, each bin's highest points averaged – the teeth's line.
 */
export function archFromTerrain(T: Terrain): Arch | null {
  const { u0, v0, h, nu, nv, H } = T;
  let cu = 0, cv = 0, n = 0, top = -Infinity;
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const w = H[i + j * nu];
      if (w === NONE) continue;
      cu += u0 + i * h;
      cv += v0 + j * h;
      n++;
      top = Math.max(top, w);
    }
  if (n < 10) return null;
  cu /= n;
  cv /= n;
  // the high part of the model (teeth, the ridge's crest)
  let lo = Infinity;
  for (const w of H) if (w !== NONE) lo = Math.min(lo, w);
  const level = lo + 0.6 * (top - lo);
  const bins = 72;
  const su = new Float64Array(bins), sv = new Float64Array(bins), cnt = new Float64Array(bins);
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const w = H[i + j * nu];
      if (w === NONE || w < level) continue;
      const u = u0 + i * h, v = v0 + j * h;
      const b = Math.floor(((Math.atan2(v - cv, u - cu) + Math.PI) / (2 * Math.PI)) * bins) % bins;
      su[b] += u;
      sv[b] += v;
      cnt[b]++;
    }
  // the bins in angular order starting after the largest empty run (the open end of the U)
  let gapEnd = 0, run = 0, bestRun = -1;
  for (let k = 0; k < 2 * bins; k++) {
    if (cnt[k % bins] === 0) {
      run++;
      if (run > bestRun) (bestRun = run), (gapEnd = (k + 1) % bins);
    } else run = 0;
  }
  const pts: [number, number][] = [];
  for (let k = 0; k < bins; k++) {
    const b = (gapEnd + k) % bins;
    if (cnt[b] > 0) pts.push([su[b] / cnt[b], sv[b] / cnt[b]]);
  }
  if (pts.length < 2) return null;
  // smoothed along its length (±6 mm, three passes; the ends stay): the bins' centres wander with
  // the teeth's shapes, the arch should not
  const a = makeArch(pts);
  if (!a) return null;
  let q = a.pts.map((p) => [p[0], p[1]] as [number, number]);
  const W = 12;
  for (let pass = 0; pass < 3; pass++) {
    const src = q;
    q = src.map((_, i) => {
      const r = Math.min(W, i, src.length - 1 - i);
      let x = 0, y = 0;
      for (let k = -r; k <= r; k++) (x += src[i + k][0]), (y += src[i + k][1]);
      return [x / (2 * r + 1), y / (2 * r + 1)] as [number, number];
    });
  }
  // (its ends carried on straight 6 mm: the bins' centres stop short of the last teeth's far sides)
  const ext = (p: [number, number], o: [number, number]): [number, number] => {
    const L = Math.hypot(p[0] - o[0], p[1] - o[1]) || 1;
    return [p[0] + ((p[0] - o[0]) / L) * 6, p[1] + ((p[1] - o[1]) / L) * 6];
  };
  const m = q.length;
  if (m >= 6) q = [ext(q[0], q[4]), ...q, ext(q[m - 1], q[m - 5])];
  return makeArch(q);
}
