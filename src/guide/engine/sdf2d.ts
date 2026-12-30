// Signed distances across the path of insertion, on the passive model's (u, v) grid: of a mask of
// grid nodes (contact surfaces, inspection windows), of a polygon (a shell's margin), of strokes (a
// painted contact surface). Negative inside. A mask's distance is smoothed a little, so the border it
// gives the guide is a smooth curve rather than the grid's staircase.

/** A (u, v) grid: node (i, j) at (u0 + i h, v0 + j h). */
export interface Grid2 {
  u0: number;
  v0: number;
  h: number;
  nu: number;
  nv: number;
}

const INF = 1e20;

/** 1D squared distance transform (Felzenszwalb & Huttenlocher) of f (length n) into d. */
function edt1(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Distance (in nodes) from every node to the nearest node where `on(i)` holds. */
function distanceTo(nu: number, nv: number, on: (o: number) => boolean): Float32Array {
  const n = Math.max(nu, nv);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const g = new Float64Array(nu * nv);
  for (let o = 0; o < g.length; o++) g[o] = on(o) ? 0 : INF;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) f[j] = g[i + j * nu];
    edt1(f, nv, d, v, z);
    for (let j = 0; j < nv; j++) g[i + j * nu] = d[j];
  }
  const out = new Float32Array(nu * nv);
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) f[i] = g[i + j * nu];
    edt1(f, nu, d, v, z);
    for (let i = 0; i < nu; i++) out[i + j * nu] = Math.sqrt(d[i]);
  }
  return out;
}

/** Gaussian blur (separable), σ in nodes. */
export function blur(src: Float32Array, nu: number, nv: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  const R = Math.max(1, Math.ceil(sigma * 2.5));
  const w: number[] = [];
  let sum = 0;
  for (let k = -R; k <= R; k++) sum += w[k + R] = Math.exp(-(k * k) / (2 * sigma * sigma));
  for (let k = 0; k < w.length; k++) w[k] /= sum;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      let a = 0;
      for (let k = -R; k <= R; k++) a += w[k + R] * src[Math.min(nu - 1, Math.max(0, i + k)) + j * nu];
      tmp[i + j * nu] = a;
    }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      let a = 0;
      for (let k = -R; k <= R; k++) a += w[k + R] * tmp[i + Math.min(nv - 1, Math.max(0, j + k)) * nu];
      out[i + j * nu] = a;
    }
  return out;
}

/**
 * Signed distance (mm) of a node mask: < 0 inside, the border halfway between an inside and an
 * outside node; smoothed with σ (mm) so its zero line is a smooth curve.
 */
export function maskDistance(mask: Uint8Array, g: Grid2, smooth = 0.35): Float32Array {
  const { nu, nv, h } = g;
  let any = false;
  for (let o = 0; o < mask.length; o++) if (mask[o]) (any = true);
  const out = new Float32Array(nu * nv);
  if (!any) return out.fill(1e3);
  const dIn = distanceTo(nu, nv, (o) => mask[o] === 1);
  const dOut = distanceTo(nu, nv, (o) => mask[o] !== 1);
  for (let o = 0; o < out.length; o++) out[o] = mask[o] ? -(dOut[o] - 0.5) * h : (dIn[o] - 0.5) * h;
  // (far values need no smoothing: clipped, so the blur does not drag the border towards them)
  for (let o = 0; o < out.length; o++) out[o] = Math.max(-6, Math.min(6, out[o]));
  return blur(out, nu, nv, smooth / h);
}

/** Signed distance (mm) of a closed polygon at every node (< 0 inside). */
export function polygonGrid(poly: readonly (readonly number[])[], g: Grid2): Float32Array {
  const out = new Float32Array(g.nu * g.nv);
  for (let j = 0; j < g.nv; j++) for (let i = 0; i < g.nu; i++) out[i + j * g.nu] = polygonDistance(poly, g.u0 + i * g.h, g.v0 + j * g.h);
  return out;
}

/** Signed distance to a closed polygon in (u, v): < 0 inside. */
export function polygonDistance(poly: readonly (readonly number[])[], u: number, v: number): number {
  let d = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    if (by > v !== ay > v && u < ((ax - bx) * (v - by)) / (ay - by) + bx) inside = !inside;
    const ex = bx - ax, ey = by - ay;
    const L = ex * ex + ey * ey;
    const t = L > 0 ? Math.max(0, Math.min(1, ((u - ax) * ex + (v - ay) * ey) / L)) : 0;
    d = Math.min(d, Math.hypot(u - ax - t * ex, v - ay - t * ey));
  }
  return inside ? -d : d;
}

/** Nodes within r of a (u, v) polyline set to `value` in the mask. */
export function paintStroke(mask: Uint8Array, g: Grid2, pts: [number, number][], r: number, value: 0 | 1) {
  const { u0, v0, h, nu, nv } = g;
  for (let s = 0; s < pts.length; s++) {
    const a = pts[s], b = pts[Math.min(s + 1, pts.length - 1)];
    const ia = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - u0) / h)), ib = Math.min(nu - 1, Math.ceil((Math.max(a[0], b[0]) + r - u0) / h));
    const ja = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - v0) / h)), jb = Math.min(nv - 1, Math.ceil((Math.max(a[1], b[1]) + r - v0) / h));
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const L = ex * ex + ey * ey;
    for (let j = ja; j <= jb; j++)
      for (let i = ia; i <= ib; i++) {
        const u = u0 + i * h, v = v0 + j * h;
        const t = L > 0 ? Math.max(0, Math.min(1, ((u - a[0]) * ex + (v - a[1]) * ey) / L)) : 0;
        if (Math.hypot(u - a[0] - t * ex, v - a[1] - t * ey) <= r) mask[i + j * nu] = value;
      }
  }
}

/** Bilinear value of a node grid at (u, v) (clamped to the grid). */
export function gridAt(f: Float32Array, g: Grid2, u: number, v: number): number {
  const x = Math.min(g.nu - 1.000001, Math.max(0, (u - g.u0) / g.h)), y = Math.min(g.nv - 1.000001, Math.max(0, (v - g.v0) / g.h));
  const i = Math.floor(x), j = Math.floor(y);
  const fx = x - i, fy = y - j;
  const o = i + j * g.nu;
  return f[o] * (1 - fx) * (1 - fy) + f[o + 1] * fx * (1 - fy) + f[o + g.nu] * (1 - fx) * fy + f[o + g.nu + 1] * fx * fy;
}
