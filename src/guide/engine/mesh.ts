// Mesh utilities for the guide and the demo scan: vertex neighbours (compressed rows) and Taubin
// smoothing (a smoothing step and an inflating one in turn, so the surface is smoothed without
// shrinking), with vertices held fixed where accuracy matters, and a clamp after every step.

/** Each vertex's neighbours across an edge (compressed rows: start[v] … start[v + 1] in `at`). */
export function neighbours(idx: ArrayLike<number>, nv: number): { start: Int32Array; at: Int32Array } {
  // every edge twice (both directions), duplicates removed per vertex
  const deg = new Int32Array(nv + 1);
  for (let t = 0; t < idx.length; t += 3) for (let j = 0; j < 3; j++) deg[idx[t + j] + 1] += 2;
  for (let v = 0; v < nv; v++) deg[v + 1] += deg[v];
  const fill = deg.slice(0, nv);
  const raw = new Int32Array(deg[nv]);
  for (let t = 0; t < idx.length; t += 3)
    for (let j = 0; j < 3; j++) {
      const a = idx[t + j];
      raw[fill[a]++] = idx[t + ((j + 1) % 3)];
      raw[fill[a]++] = idx[t + ((j + 2) % 3)];
    }
  const start = new Int32Array(nv + 1);
  const at: number[] = [];
  for (let v = 0; v < nv; v++) {
    start[v] = at.length;
    const seen = new Set<number>();
    for (let e = deg[v]; e < deg[v + 1]; e++) if (!seen.has(raw[e])) seen.add(raw[e]), at.push(raw[e]);
  }
  start[nv] = at.length;
  return { start, at: Int32Array.from(at) };
}

/**
 * Taubin smoothing in place: `iterations` pairs of steps (λ, then μ < −λ). Vertices with `fixed[v]`
 * stay; `clamp(pos, v)` (optional) is applied to a vertex after every step (e.g. to keep it out of
 * the passive model).
 */
export function taubin(
  pos: Float32Array,
  idx: ArrayLike<number>,
  iterations: number,
  opts: { lambda?: number; mu?: number; fixed?: Uint8Array; clamp?: (pos: Float32Array, v: number) => void; nb?: { start: Int32Array; at: Int32Array } } = {},
) {
  const nv = pos.length / 3;
  const { start, at } = opts.nb ?? neighbours(idx, nv);
  const lambda = opts.lambda ?? 0.5, mu = opts.mu ?? -0.53;
  const fixed = opts.fixed;
  const next = new Float32Array(pos.length);
  const step = (f: number) => {
    for (let v = 0; v < nv; v++) {
      const o = v * 3;
      const n = start[v + 1] - start[v];
      if ((fixed && fixed[v]) || !n) {
        next[o] = pos[o];
        next[o + 1] = pos[o + 1];
        next[o + 2] = pos[o + 2];
        continue;
      }
      let x = 0, y = 0, z = 0;
      for (let e = start[v]; e < start[v + 1]; e++) {
        const q = at[e] * 3;
        x += pos[q];
        y += pos[q + 1];
        z += pos[q + 2];
      }
      next[o] = pos[o] + f * (x / n - pos[o]);
      next[o + 1] = pos[o + 1] + f * (y / n - pos[o + 1]);
      next[o + 2] = pos[o + 2] + f * (z / n - pos[o + 2]);
    }
    pos.set(next);
    if (opts.clamp) for (let v = 0; v < nv; v++) if (!(fixed && fixed[v])) opts.clamp(pos, v);
  };
  for (let i = 0; i < iterations; i++) {
    step(lambda);
    step(mu);
  }
}

/** The vertices on the mesh's open border (edges with one triangle). */
export function borderVertices(idx: ArrayLike<number>, nv: number): Uint8Array {
  const count = new Map<number, number>();
  for (let t = 0; t < idx.length; t += 3)
    for (let j = 0; j < 3; j++) {
      const a = idx[t + j], b = idx[t + ((j + 1) % 3)];
      const k = a < b ? a * nv + b : b * nv + a;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  const out = new Uint8Array(nv);
  for (const [k, c] of count)
    if (c === 1) {
      out[Math.floor(k / nv)] = 1;
      out[k % nv] = 1;
    }
  return out;
}
