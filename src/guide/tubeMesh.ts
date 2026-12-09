// Exact meshes of guide tubes (and other hollow cylinders): an outer wall, a bore and the two ring
// faces, closed and consistently oriented (outward normals) – drawn in every view and exported.

import { Vec3, addScaled, cross, normalize } from '../math';

export interface TriMesh {
  pos: Float32Array;
  idx: Uint32Array;
}

/** Two unit vectors perpendicular to `a` (and to each other). */
export function basisOf(a: Vec3): [Vec3, Vec3] {
  const e1 = normalize(Math.abs(a[2]) < 0.9 ? cross(a, [0, 0, 1]) : cross(a, [1, 0, 0]));
  return [e1, cross(a, e1)];
}

/**
 * A hollow cylinder from `bottom` along unit `up`, `height` long, radii `rIn` (bore) and `rOut`;
 * `rIn` 0: a solid cylinder. `n` segments around.
 */
export function hollowCylinder(bottom: Vec3, up: Vec3, height: number, rIn: number, rOut: number, n = 64): TriMesh {
  const [e1, e2] = basisOf(up);
  const top = addScaled(bottom, up, height);
  const pos: number[] = [];
  const ring = (c: Vec3, r: number) => {
    const start = pos.length / 3;
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * i) / n;
      const p = addScaled(addScaled(c, e1, r * Math.cos(t)), e2, r * Math.sin(t));
      pos.push(p[0], p[1], p[2]);
    }
    return start;
  };
  const idx: number[] = [];
  const ob = ring(bottom, rOut), ot = ring(top, rOut);
  if (rIn > 0) {
    const ib = ring(bottom, rIn), it = ring(top, rIn);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(ob + i, ob + j, ot + j, ob + i, ot + j, ot + i); // outer wall (normals out)
      idx.push(ib + i, it + j, ib + j, ib + i, it + i, it + j); // bore (normals into the bore)
      idx.push(ot + i, ot + j, it + j, ot + i, it + j, it + i); // top ring (normal up)
      idx.push(ob + i, ib + j, ob + j, ob + i, ib + i, ib + j); // bottom ring (normal down)
    }
  } else {
    const cb = pos.length / 3;
    pos.push(...bottom);
    const ct = pos.length / 3;
    pos.push(...top);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(ob + i, ob + j, ot + j, ob + i, ot + j, ot + i);
      idx.push(ct, ot + i, ot + j);
      idx.push(cb, ob + j, ob + i);
    }
  }
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}
