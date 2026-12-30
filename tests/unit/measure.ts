// Measuring an exported mesh as a lab would: the cylinders of its bores fitted to the surface points
// (least squares: axis point, direction and radius free), compared with the plan.
import type { Vec3 } from '../../src/math';

export interface CylFit {
  /** the fitted axis' point nearest the planned point, its direction (unit, along the planned one) */
  a: Vec3;
  d: Vec3;
  r: number;
  /** root mean square of the points' distances from the fitted cylinder, mm */
  rms: number;
  n: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Points of `pos` within `tol` of the planned cylinder (a, d, r), between t0 and t1 along it from a. */
export function pointsOn(pos: ArrayLike<number>, a: Vec3, d: Vec3, r: number, t0: number, t1: number, tol = 0.05): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < pos.length; i += 3) {
    const q: Vec3 = [pos[i] - a[0], pos[i + 1] - a[1], pos[i + 2] - a[2]];
    const t = dot(q, d);
    if (t < t0 || t > t1) continue;
    const rr = Math.hypot(q[0] - t * d[0], q[1] - t * d[1], q[2] - t * d[2]);
    if (Math.abs(rr - r) < tol) out.push([pos[i], pos[i + 1], pos[i + 2]]);
  }
  return out;
}

/** Least-squares cylinder through `pts`, starting from the planned one (Gauss–Newton, 5 parameters). */
export function fitCylinder(pts: Vec3[], a0: Vec3, d0: Vec3, r0: number): CylFit {
  // parameters: the axis through a0 + x e1 + y e2 with direction d0 + p e1 + q e2 (normalised), radius r
  const e1 = norm(cross(d0, Math.abs(d0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const e2 = cross(d0, e1);
  let P = [0, 0, 0, 0, r0];
  const axis = (p: number[]) => {
    const a: Vec3 = [a0[0] + p[0] * e1[0] + p[1] * e2[0], a0[1] + p[0] * e1[1] + p[1] * e2[1], a0[2] + p[0] * e1[2] + p[1] * e2[2]];
    const d = norm([d0[0] + p[2] * e1[0] + p[3] * e2[0], d0[1] + p[2] * e1[1] + p[3] * e2[1], d0[2] + p[2] * e1[2] + p[3] * e2[2]]);
    return { a, d };
  };
  const res = (p: number[]) => {
    const { a, d } = axis(p);
    return pts.map((x) => {
      const q = sub(x, a);
      const c = cross(q, d);
      return Math.hypot(c[0], c[1], c[2]) - p[4];
    });
  };
  for (let it = 0; it < 30; it++) {
    const r = res(P);
    const J: number[][] = [];
    for (let k = 0; k < 5; k++) {
      const Q = P.slice();
      Q[k] += 1e-6;
      const rk = res(Q);
      J.push(rk.map((v, i) => (v - r[i]) / 1e-6));
    }
    // normal equations (5 × 5)
    const A = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (_, j) => J[i].reduce((s, v, n) => s + v * J[j][n], 0)));
    const b = Array.from({ length: 5 }, (_, i) => -J[i].reduce((s, v, n) => s + v * r[n], 0));
    const dx = solve(A, b);
    P = P.map((v, i) => v + dx[i]);
    if (Math.hypot(...dx) < 1e-10) break;
  }
  const { a, d } = axis(P);
  // the axis point nearest a0
  const t = dot(sub(a0, a), d);
  const r = res(P);
  return { a: [a[0] + t * d[0], a[1] + t * d[1], a[2] + t * d[2]], d, r: P[4], rms: Math.sqrt(r.reduce((s, v) => s + v * v, 0) / r.length), n: pts.length };
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || !M[c][c]) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (row[i] ? row[n] / row[i] : 0));
}

/** Angle between two directions, degrees. */
export const angleDeg = (a: Vec3, b: Vec3) => (Math.acos(Math.min(1, Math.abs(dot(norm(a), norm(b))))) * 180) / Math.PI;

/** Distance of point p from the line (a, d). */
export function lineDistance(p: Vec3, a: Vec3, d: Vec3): number {
  const c = cross(sub(p, a), norm(d));
  return Math.hypot(c[0], c[1], c[2]);
}

/** Apply a 3 × 4 affine (row-major, 12 or 16 numbers) to a point / a direction. */
export const affPoint = (m: number[], p: Vec3): Vec3 => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
export const affDir = (m: number[], d: Vec3): Vec3 => norm([m[0] * d[0] + m[1] * d[1] + m[2] * d[2], m[4] * d[0] + m[5] * d[1] + m[6] * d[2], m[8] * d[0] + m[9] * d[1] + m[10] * d[2]]);
