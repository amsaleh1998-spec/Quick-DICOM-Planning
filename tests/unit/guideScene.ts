// A made-up scene for the guide's geometry tests: a gum plane (z = 0) with two bulging teeth (an
// undercut below their widest point), the guide coming down onto it (path −z), and checks on a
// built guide: closed, one piece, never inside the passive model, fitting surface on it, bores and
// drill channels clear.
import type { Vec3 } from '../../src/math';
import { NONE, PathFrame, Terrain, cover, dilate, emptyTerrain, pathFrame, rasterize, terrainAt, toFrame } from '../../src/guide/engine/terrain';
import type { BoreSpec, GuideMesh } from '../../src/guide/engine/field';

/** Teeth: spheres of radius 4 centred 2.5 mm above the gum. */
export const TEETH: Vec3[] = [
  [0, 0, 2.5],
  [-9, 2, 2.5],
];

export function scene(): { pos: Float32Array; idx: Uint32Array } {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = 100;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push(-25 + (50 * i) / n, -15 + (30 * j) / n, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = i + j * (n + 1);
      idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  for (const c of TEETH) {
    const base = pos.length / 3;
    const st = 48, sl = 96;
    for (let t = 0; t <= st; t++)
      for (let p = 0; p < sl; p++) {
        const th = (Math.PI * t) / st, ph = (2 * Math.PI * p) / sl;
        pos.push(c[0] + 4 * Math.sin(th) * Math.cos(ph), c[1] + 4 * Math.sin(th) * Math.sin(ph), c[2] + 4 * Math.cos(th));
      }
    for (let t = 0; t < st; t++)
      for (let p = 0; p < sl; p++) {
        const a = base + t * sl + p, b = base + t * sl + ((p + 1) % sl);
        idx.push(a, a + sl, b, b, a + sl, b + sl);
      }
  }
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

/** The scene's offset passive model along −z (offset 0.1 mm, grid h). */
export function passiveOf(h = 0.2, offset = 0.1): { fr: PathFrame; Hp: Terrain } {
  const s = scene();
  const fr = pathFrame([0, 0, -1]);
  // (in the path frame u = −y, v = x: the scene's 30 × 50 mm)
  const H = rasterize(emptyTerrain(-15, -25, 15, 25, h), s.pos, s.idx, fr);
  cover(H, s.pos, s.idx, fr);
  return { fr, Hp: dilate(H, offset) };
}

export function closedAndOriented(idx: Uint32Array): boolean {
  const e = new Map<string, number>();
  for (let i = 0; i < idx.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const k = `${idx[i + j]},${idx[i + ((j + 1) % 3)]}`;
      e.set(k, (e.get(k) ?? 0) + 1);
    }
  for (const [k, n] of e) {
    const [a, b] = k.split(',');
    if (n !== 1 || e.get(`${b},${a}`) !== 1) return false;
  }
  return true;
}

export interface GuideChecks {
  /** vertices under the passive model (more than 1 µm) */
  entered: number;
  /** fitting-surface vertices, and their largest distance from the passive model (mm) */
  fitting: number;
  fit: number;
  /** per bore: vertices on it, the largest radius error (mm), vertices inside it */
  bores: { n: number; rErr: number; inside: number }[];
  /** vertices inside a drill channel above its tube */
  inAccess: number;
}

export function checkGuide(g: GuideMesh, fr: PathFrame, Hp: Terrain, bores: BoreSpec[], access: BoreSpec[] = []): GuideChecks {
  let entered = 0, fitting = 0, fit = 0, inAccess = 0;
  for (let i = 0; i < g.tag.length; i++) {
    const q = toFrame(fr, g.pos, i * 3);
    const T = terrainAt(Hp, q[0], q[1]);
    if (T === NONE) continue;
    if (q[2] < T - 1e-3) entered++;
    if (g.tag[i] === 1) {
      fitting++;
      fit = Math.max(fit, Math.abs(q[2] - T));
    }
  }
  const radial = (p: Vec3, b: BoreSpec) => {
    const q = [p[0] - b.a[0], p[1] - b.a[1], p[2] - b.a[2]];
    const t = q[0] * b.d[0] + q[1] * b.d[1] + q[2] * b.d[2];
    return { t, r: Math.hypot(q[0] - t * b.d[0], q[1] - t * b.d[1], q[2] - t * b.d[2]) };
  };
  const out = bores.map((b) => {
    let n = 0, rErr = 0, inside = 0;
    for (let i = 0; i < g.tag.length; i++) {
      const p: Vec3 = [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]];
      const { r } = radial(p, b);
      if (r < b.r - 1e-3) inside++;
      if (g.tag[i] === 2 && Math.abs(r - b.r) < 0.05) {
        n++;
        rErr = Math.max(rErr, Math.abs(r - b.r));
      }
    }
    return { n, rErr, inside };
  });
  for (const b of access)
    for (let i = 0; i < g.tag.length; i++) {
      const { t, r } = radial([g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]], b);
      if (t > 1e-3 && r < b.r - 1e-3) inAccess++;
    }
  return { entered, fitting, fit, bores: out, inAccess };
}
