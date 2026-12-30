// The CBCT's side of the automatic alignment: where the crowns are on a jaw's surface. Enamel and
// restorations are the brightest things in the jaws and lie next to the occlusal plane, so the crowns
// are found the same way on segmented teeth, on a whole segmented jaw and on a plain threshold.

import type { Vec3 } from './math';
import type { Volume } from './volume';
import type { ScalarGrid } from './stl';
import { occlusalSplit } from './ai/dsPlan';
import { Affine, apply, axisAngle, compose, fromRot, rotV } from './affine';
import { solve6 } from './register';
import type { Jaw } from './autoAlign';

/** crowns reach this far beyond the occlusal plane (overbite, a tilted plane) and this far from it (mm) */
const BEYOND = 6;
const AWAY = 16;
/** at most this much crown surface per jaw (mm²): about sixteen teeth */
const CROWN_AREA = 2600;

/** Height (along `up`, mm) at which the jaws meet. `bone`: the grey value from which it is bone. */
export function bitePlane(vol: Volume, up: Vec3, bone = vol.boneThreshold()): number {
  const a = [0, 1, 2].reduce((m, k) => (Math.abs(up[k]) > Math.abs(up[m]) ? k : m), 0);
  const c = vol.center;
  const at = [...c] as Vec3;
  at[a] = occlusalSplit(vol.data, vol.dims, vol.spacing, [0, 0, 0], vol.extent, a, bone);
  return at[0] * up[0] + at[1] * up[1] + at[2] * up[2];
}

/**
 * The scan's grey values around the bite (both jaws' crowns), as a field to take the surface from:
 * inside ⇔ at least `iso`. For a scan without segments.
 */
export function biteGrid(vol: Volume, up: Vec3, bite: number, iso: number, spacing = 0.32): ScalarGrid {
  const st = [0, 1, 2].map((k) => Math.max(1, Math.round(spacing / vol.spacing[k])));
  const a = [0, 1, 2].reduce((m, k) => (Math.abs(up[k]) > Math.abs(up[m]) ? k : m), 0);
  // the bite's height along that axis at the middle of the scan; a tilted plane still fits in the band
  const c = vol.center;
  const at = (bite - (c[0] * up[0] + c[1] * up[1] + c[2] * up[2] - c[a] * up[a])) / up[a];
  const lo = [0, 0, 0], hi = [vol.nx - 1, vol.ny - 1, vol.nz - 1];
  lo[a] = Math.max(0, Math.floor((at - AWAY) / vol.spacing[a]));
  hi[a] = Math.min(hi[a], Math.ceil((at + AWAY) / vol.spacing[a]));
  const n = [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / st[k]) + 3);
  const s = new Float32Array(n[0] * n[1] * n[2]).fill(-Infinity);
  for (let z = 1; z < n[2] - 1; z++)
    for (let y = 1; y < n[1] - 1; y++) {
      const o = n[0] * (y + n[1] * z);
      const v = vol.nx * (lo[1] + (y - 1) * st[1] + vol.ny * (lo[2] + (z - 1) * st[2]));
      for (let x = 1; x < n[0] - 1; x++) s[o + x] = vol.data[v + lo[0] + (x - 1) * st[0]] - iso;
    }
  return {
    nx: n[0], ny: n[1], nz: n[2], s,
    origin: [0, 1, 2].map((k) => (lo[k] - st[k]) * vol.spacing[k]) as Vec3,
    step: [0, 1, 2].map((k) => st[k] * vol.spacing[k]) as Vec3,
  };
}

/** Whether a height lies where the crowns of a jaw can be. */
export const inBand = (jaw: Jaw, h: number, bite: number) => {
  const d = jaw === 'upper' ? h - bite : bite - h;
  return d > -BEYOND && d < AWAY;
};

/**
 * The points of a jaw's surface that lie on crowns: the brightest ones (just below the surface) near
 * the occlusal plane. `cell` = spacing of the points (mm).
 */
export function crownsInCbct(vol: Volume, surf: { pts: Float32Array; nrm: Float32Array }, jaw: Jaw, up: Vec3, bite: number, cell: number): { pts: Float32Array; nrm: Float32Array } {
  const { pts, nrm } = surf;
  const list: { i: number; v: number }[] = [];
  for (let i = 0; i < pts.length; i += 3) {
    if (!inBand(jaw, pts[i] * up[0] + pts[i + 1] * up[1] + pts[i + 2] * up[2], bite)) continue;
    let v = -Infinity;
    for (const d of [0.4, 0.8, 1.2]) v = Math.max(v, vol.sample([pts[i] - nrm[i] * d, pts[i + 1] - nrm[i + 1] * d, pts[i + 2] - nrm[i + 2] * d]));
    list.push({ i, v });
  }
  list.sort((a, b) => b.v - a.v);
  // (a point per cell the surface passes through: about 1.5 per cell² of surface)
  const n = Math.min(list.length, Math.round((1.5 * CROWN_AREA) / (cell * cell)));
  // no enamel at all this far down the list: darker than halfway from typical bone to the crowns
  const at = (q: number) => list[Math.min(list.length - 1, Math.floor(q))]?.v ?? 0;
  const floor = (at(list.length * 0.5) + at(n * 0.1)) / 2;
  const keep = list.slice(0, n).filter((x) => x.v >= Math.min(floor, at(n * 0.25)));
  const out = { pts: new Float32Array(keep.length * 3), nrm: new Float32Array(keep.length * 3) };
  keep.forEach(({ i }, o) => {
    for (let k = 0; k < 3; k++) (out.pts[o * 3 + k] = pts[i + k]), (out.nrm[o * 3 + k] = nrm[i + k]);
  });
  return out;
}

/** the edge of a crown in the grey values is looked for this far from the surface (mm) */
const EDGE_REACH = 1.2;
const EDGE_STEP = 0.1;

/**
 * Last fine-tuning, on the CBCT itself: every crown point looks along its normal for the steepest fall
 * of the grey value from inside to outside – the edge of the enamel – and the scan is moved (rigidly)
 * so its surface lies on those edges. A segment or a threshold puts the surface a little inside or
 * outside of the tooth; the edge does not depend on either. Returns the position and, for the points
 * with an edge, how far off they are (mm).
 */
export function refineOnEdges(vol: Volume, c: { pos: Float32Array; nrm: Float32Array }, T0: Affine): { T: Affine; rms: number; used: number } {
  const n = c.pos.length / 3;
  const K = Math.round((2 * EDGE_REACH) / EDGE_STEP) + 1;
  const prof = new Float64Array(K);
  // (CBCT grey values are not calibrated: measured between air and bone)
  const bone = vol.boneThreshold();
  const win = vol.autoWindow();
  const air = win.center - win.width / 2;
  const least = (bone - air) / 6, inside = air + 1.2 * (bone - air);
  const p = [0, 0, 0];
  let T = T0.slice();
  let rms = Infinity, used = 0;

  for (let it = 0; it < 25; it++) {
    const A = new Float64Array(36), b = new Float64Array(6);
    // the reach closes in as the scan settles
    const reach = it < 8 ? EDGE_REACH : 0.7;
    let s2 = 0;
    used = 0;
    for (let i = 0; i < n; i++) {
      apply(T, c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2], p);
      const m = rotV(T, [c.nrm[i * 3], c.nrm[i * 3 + 1], c.nrm[i * 3 + 2]]);
      for (let k = 0; k < K; k++) {
        const d = -EDGE_REACH + k * EDGE_STEP;
        prof[k] = vol.sample([p[0] + m[0] * d, p[1] + m[1] * d, p[2] + m[2] * d]);
      }
      // steepest fall over 0.4 mm
      let best = 0, at = -1;
      for (let k = 2; k < K - 2; k++) {
        const fall = prof[k - 2] - prof[k + 2];
        if (fall > best && Math.abs(-EDGE_REACH + k * EDGE_STEP) <= reach) (best = fall), (at = k);
      }
      if (at < 3 || at > K - 4 || best < least || prof[Math.max(0, at - 4)] < inside) continue;
      const f0 = prof[at - 3] - prof[at + 1], f1 = best, f2 = prof[at - 1] - prof[at + 3];
      const den = f0 - 2 * f1 + f2;
      const r = -(-EDGE_REACH + (at + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (f0 - f2)) / den)) : 0)) * EDGE_STEP);
      const J = [p[1] * m[2] - p[2] * m[1], p[2] * m[0] - p[0] * m[2], p[0] * m[1] - p[1] * m[0], m[0], m[1], m[2]];
      const w = Math.abs(r) < 0.2 ? 1 : 0.2 / Math.abs(r);
      for (let a = 0; a < 6; a++) {
        b[a] -= w * J[a] * r;
        for (let q = 0; q < 6; q++) A[a * 6 + q] += w * J[a] * J[q];
      }
      s2 += Math.min(r * r, 0.25);
      used++;
    }
    rms = used ? Math.sqrt(s2 / used) : Infinity;
    if (used < 60) return { T: T0, rms: Infinity, used };
    const x = solve6(A, b);
    if (!x) break;
    const ang = Math.hypot(x[0], x[1], x[2]);
    T = compose(fromRot(ang > 1e-12 ? axisAngle([x[0] / ang, x[1] / ang, x[2] / ang], ang) : [1, 0, 0, 0, 1, 0, 0, 0, 1], [x[3], x[4], x[5]]), T);
    if (it > 8 && ang < 1e-6 && Math.hypot(x[3], x[4], x[5]) < 1e-4) break;
  }
  return { T, rms, used };
}
