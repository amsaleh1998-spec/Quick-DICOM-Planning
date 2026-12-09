// The guide as a field on a 3D grid, and its mesh.
//
// Everything is in the path frame (u, v across the path of insertion, w along it towards the
// guide) on a grid whose (u, v) nodes are the passive model's terrain samples. The field is < 0
// inside the guide. It is built in this order, so the rules hold by construction:
//
//   body   = shell or pads (+ soft-tissue areas) ∪ bars ∪ freeform additions
//   body   = body − freeform removals, then smoothed where asked
//   solid  = body ∪ tubes                       (tubes after the edits: never filled, moved or deformed)
//   solid  = solid − passive model              (never enters it; its fitting surface lies on it)
//   solid  = solid − bores and drill channels   (last: always clear, true cylinders)
//
// The passive model's term is w − Hp(u, v): exactly linear along every grid edge (Hp is bilinear
// between the nodes), so the mesher puts fitting-surface vertices on it; they are snapped to it
// exactly afterwards, as bore vertices are projected onto their cylinders – the mesh is then exact
// where accuracy matters, whatever the grid's resolution.

import type { Vec3 } from '../../math';
import { isoSurface } from '../../stl';
import { NONE, PathFrame, Terrain, dilate, fromFrame, terrainAt, toFrame } from './terrain';

/** A cylinder along unit `d` from `a` (its bottom centre), `h` long – a tube's outside. */
export interface CylSpec {
  a: Vec3;
  d: Vec3;
  h: number;
  r: number;
}
/** A bore or drill channel: the infinite cylinder of radius `r` around the line a + t d. */
export interface BoreSpec {
  a: Vec3;
  d: Vec3;
  r: number;
  /** what seat it is (a library sleeve's, or a custom bore of its Ø): its export offset is looked up by this */
  key?: string;
}
/** A bar: a tube of radius `r` along a polyline. */
export interface BarSpec {
  pts: Vec3[];
  r: number;
}
/** A pad on the passive model: what lies within `r` of `c` (and within the pad thickness of the model). */
export interface PadSpec {
  c: Vec3;
  r: number;
}
/** A freeform stroke: spheres of radius `r` along `pts`. */
export interface StrokeSpec {
  mode: 'add' | 'remove' | 'smooth';
  pts: Vec3[];
  r: number;
}

export interface GuideSpec {
  kind: 'frame' | 'shell';
  /** grid step (mm) – the terrain's */
  h: number;
  /** shell guide: its margin (u, v), closed; its thickness */
  margin: [number, number][] | null;
  thickness: number;
  /** frame guide: pads on the teeth, soft-tissue areas (u, v polygons), their thickness */
  pads: PadSpec[];
  areas: [number, number][][];
  padThickness: number;
  bars: BarSpec[];
  tubes: CylSpec[];
  bores: BoreSpec[];
  /** the drill's way in: from each tube's top (a), along d away from the jaw, a channel of radius r kept clear */
  access?: BoreSpec[];
  strokes: StrokeSpec[];
}

export interface GuideMesh {
  pos: Float32Array;
  idx: Uint32Array;
  /** per vertex: 1 on the fitting surface (snapped onto the passive model), 2 on a bore, 3 on a drill's way in over a tube, 0 elsewhere */
  tag: Uint8Array;
}

// ---- distances ---------------------------------------------------------------------------------

function segDist(px: number, py: number, pz: number, a: Vec3, b: Vec3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const qx = px - a[0], qy = py - a[1], qz = pz - a[2];
  const L = dx * dx + dy * dy + dz * dz;
  const t = L > 0 ? Math.max(0, Math.min(1, (qx * dx + qy * dy + qz * dz) / L)) : 0;
  return Math.hypot(qx - t * dx, qy - t * dy, qz - t * dz);
}

/** Signed distance to a closed polygon in (u, v): < 0 inside. */
export function polygonDistance(poly: [number, number][], u: number, v: number): number {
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

// ---- the grid ------------------------------------------------------------------------------------

export interface Grid {
  /** grid node (i, j, k) is at u = u0 + i h, v = v0 + j h, w = w0 + k h; (i0, j0): its terrain node */
  u0: number;
  v0: number;
  w0: number;
  h: number;
  nu: number;
  nv: number;
  nw: number;
  i0: number;
  j0: number;
  f: Float32Array;
}

/** Frame coordinates of the corners of everything, padded. */
function boundsOf(spec: GuideSpec, fr: PathFrame, Hp: Terrain): { lo: Vec3; hi: Vec3 } {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const add = (p: Vec3, r: number) => {
    const q = toFrame(fr, p);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], q[k] - r);
      hi[k] = Math.max(hi[k], q[k] + r);
    }
  };
  const addUV = (u: number, v: number, r: number) => {
    lo[0] = Math.min(lo[0], u - r);
    hi[0] = Math.max(hi[0], u + r);
    lo[1] = Math.min(lo[1], v - r);
    hi[1] = Math.max(hi[1], v + r);
  };
  for (const t of spec.tubes) {
    add(t.a, t.r);
    add([t.a[0] + t.d[0] * t.h, t.a[1] + t.d[1] * t.h, t.a[2] + t.d[2] * t.h], t.r);
  }
  for (const b of spec.bars) for (const p of b.pts) add(p, b.r);
  for (const p of spec.pads) add(p.c, p.r);
  for (const s of spec.strokes) if (s.mode === 'add') for (const p of s.pts) add(p, s.r);
  for (const [u, v] of spec.margin ?? []) addUV(u, v, 0);
  for (const a of spec.areas) for (const [u, v] of a) addUV(u, v, 0);
  // the terrain under all that: its highest point + the thicknesses, its lowest point
  const t = Math.max(spec.thickness, spec.padThickness);
  for (let j = 0; j < Hp.nv; j++)
    for (let i = 0; i < Hp.nu; i++) {
      const u = Hp.u0 + i * Hp.h, v = Hp.v0 + j * Hp.h;
      if (u < lo[0] - 1 || u > hi[0] + 1 || v < lo[1] - 1 || v > hi[1] + 1) continue;
      const w = Hp.H[i + j * Hp.nu];
      if (w === NONE) continue;
      lo[2] = Math.min(lo[2], w - 1);
      hi[2] = Math.max(hi[2], w + t + 1);
    }
  return { lo, hi };
}

/**
 * Build the guide: its field on the grid and the mesh of its surface (closed, outward normals),
 * snapped exactly onto the passive model and the bores. `progress`: share done.
 */
export async function buildGuide(spec: GuideSpec, fr: PathFrame, Hp: Terrain, progress: (f: number, stage: string) => void = () => {}): Promise<GuideMesh & { grid: Grid; components: number; debris: number; volumes: number[] }> {
  const h = Hp.h;
  const { lo, hi } = boundsOf(spec, fr, Hp);
  if (!Number.isFinite(lo[0]) || !Number.isFinite(lo[2])) throw new Error('Nothing to build the guide from: add tubes, contacts or a margin, over the passive model.');
  // grid nodes on the terrain's (u, v) nodes, with a layer of padding outside
  const i0 = Math.floor((lo[0] - Hp.u0) / h) - 2, j0 = Math.floor((lo[1] - Hp.v0) / h) - 2;
  const nu = Math.ceil((hi[0] - Hp.u0) / h) + 3 - i0, nv = Math.ceil((hi[1] - Hp.v0) / h) + 3 - j0;
  const w0 = Math.floor(lo[2] / h) * h - 2 * h;
  const nw = Math.ceil((hi[2] - w0) / h) + 3;
  if (nu * nv * nw > 60e6) throw new Error('The guide is too large for this grid – use a coarser grid (Settings).');
  const u0 = Hp.u0 + i0 * h, v0 = Hp.v0 + j0 * h;
  const N = nu * nv * nw;
  const nuv = nu * nv;
  const body = new Float32Array(N).fill(1e3);
  const at = (i: number, j: number, k: number) => i + j * nu + k * nuv;
  // terrain (and its offsets for the shell / pads) on the grid's (u, v) nodes
  const tAt = (T: Terrain, i: number, j: number) => {
    const ii = i + i0, jj = j + j0;
    return ii < 0 || jj < 0 || ii >= T.nu || jj >= T.nv ? NONE : T.H[ii + jj * T.nu];
  };
  progress(0.02, 'Preparing');
  const shellTop = spec.kind === 'shell' && spec.margin ? dilate(Hp, spec.thickness) : null;
  const padTop = spec.kind === 'frame' && (spec.pads.length || spec.areas.length) ? dilate(Hp, spec.padThickness) : null;

  // a node box (grid indices) around frame-space bounds
  const box = (blo: Vec3, bhi: Vec3) => ({
    ia: Math.max(0, Math.floor((blo[0] - u0) / h)),
    ib: Math.min(nu - 1, Math.ceil((bhi[0] - u0) / h)),
    ja: Math.max(0, Math.floor((blo[1] - v0) / h)),
    jb: Math.min(nv - 1, Math.ceil((bhi[1] - v0) / h)),
    ka: Math.max(0, Math.floor((blo[2] - w0) / h)),
    kb: Math.min(nw - 1, Math.ceil((bhi[2] - w0) / h)),
  });
  const frameBox = (pts: Vec3[], r: number) => {
    const blo: Vec3 = [Infinity, Infinity, Infinity], bhi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) {
      const q = toFrame(fr, p);
      for (let k = 0; k < 3; k++) {
        blo[k] = Math.min(blo[k], q[k] - r);
        bhi[k] = Math.max(bhi[k], q[k] + r);
      }
    }
    return box(blo, bhi);
  };
  const world = (i: number, j: number, k: number) => fromFrame(fr, u0 + i * h, v0 + j * h, w0 + k * h);

  // shell / soft-tissue areas: below the offset top, inside the polygon
  const slab = (poly: [number, number][], top: Terrain) => {
    let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity;
    for (const [u, v] of poly) (ulo = Math.min(ulo, u)), (uhi = Math.max(uhi, u)), (vlo = Math.min(vlo, v)), (vhi = Math.max(vhi, v));
    const b = box([ulo - h, vlo - h, w0], [uhi + h, vhi + h, w0 + nw * h]);
    for (let j = b.ja; j <= b.jb; j++)
      for (let i = b.ia; i <= b.ib; i++) {
        const T = tAt(top, i, j);
        if (T === NONE) continue;
        const sd = polygonDistance(poly, u0 + i * h, v0 + j * h);
        for (let k = 0; k < nw; k++) {
          const f = Math.max(w0 + k * h - T, sd);
          const o = at(i, j, k);
          if (f < body[o]) body[o] = f;
        }
      }
  };
  if (shellTop && spec.margin) slab(spec.margin, shellTop);
  if (padTop) for (const a of spec.areas) if (a.length >= 3) slab(a, padTop);
  // pads: a ball around the contact, as deep as the pad thickness over the model
  if (padTop)
    for (const p of spec.pads) {
      const b = frameBox([p.c], p.r);
      for (let k = b.ka; k <= b.kb; k++)
        for (let j = b.ja; j <= b.jb; j++)
          for (let i = b.ia; i <= b.ib; i++) {
            const T = tAt(padTop, i, j);
            if (T === NONE) continue;
            const x = world(i, j, k);
            const f = Math.max(Math.hypot(x[0] - p.c[0], x[1] - p.c[1], x[2] - p.c[2]) - p.r, w0 + k * h - T);
            const o = at(i, j, k);
            if (f < body[o]) body[o] = f;
          }
    }
  progress(0.15, 'Bars');
  const sweep = (pts: Vec3[], r: number, fn: (o: number, d: number) => void) => {
    const b = frameBox(pts, r + 2 * h);
    for (let k = b.ka; k <= b.kb; k++)
      for (let j = b.ja; j <= b.jb; j++)
        for (let i = b.ia; i <= b.ib; i++) {
          const x = world(i, j, k);
          let d = Infinity;
          if (pts.length === 1) d = Math.hypot(x[0] - pts[0][0], x[1] - pts[0][1], x[2] - pts[0][2]);
          for (let s = 0; s + 1 < pts.length; s++) d = Math.min(d, segDist(x[0], x[1], x[2], pts[s], pts[s + 1]));
          fn(at(i, j, k), d - r);
        }
  };
  for (const bar of spec.bars) sweep(bar.pts, bar.r, (o, d) => d < body[o] && (body[o] = d));
  // freeform: additions and removals in their order, then smoothing where asked
  for (const s of spec.strokes) {
    if (s.mode === 'add') sweep(s.pts, s.r, (o, d) => d < body[o] && (body[o] = d));
    else if (s.mode === 'remove') sweep(s.pts, s.r, (o, d) => -d > body[o] && (body[o] = -d));
  }
  const smooth = spec.strokes.filter((s) => s.mode === 'smooth');
  if (smooth.length) {
    const mask = new Uint8Array(N);
    for (const s of smooth) sweep(s.pts, s.r, (o, d) => d <= 0 && (mask[o] = 1));
    for (let pass = 0; pass < 3; pass++) {
      const src = body.slice();
      for (let k = 1; k < nw - 1; k++)
        for (let j = 1; j < nv - 1; j++)
          for (let i = 1; i < nu - 1; i++) {
            const o = at(i, j, k);
            if (!mask[o]) continue;
            let sum = 0;
            for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) sum += src[o + di + dj * nu + dk * nuv];
            body[o] = sum / 27;
          }
    }
  }
  progress(0.3, 'Tubes');
  // tubes: after the edits, so nothing fills, moves or deforms them
  for (const t of spec.tubes) {
    const top: Vec3 = [t.a[0] + t.d[0] * t.h, t.a[1] + t.d[1] * t.h, t.a[2] + t.d[2] * t.h];
    const b = frameBox([t.a, top], t.r + 2 * h);
    for (let k = b.ka; k <= b.kb; k++)
      for (let j = b.ja; j <= b.jb; j++)
        for (let i = b.ia; i <= b.ib; i++) {
          const x = world(i, j, k);
          const qx = x[0] - t.a[0], qy = x[1] - t.a[1], qz = x[2] - t.a[2];
          const ax = qx * t.d[0] + qy * t.d[1] + qz * t.d[2];
          const rad = Math.hypot(qx - ax * t.d[0], qy - ax * t.d[1], qz - ax * t.d[2]);
          const f = Math.max(rad - t.r, Math.abs(ax - t.h / 2) - t.h / 2);
          const o = at(i, j, k);
          if (f < body[o]) body[o] = f;
        }
  }
  progress(0.4, 'Passive model');
  // never inside the passive model; bores and drill channels clear; the grid's border outside
  for (let k = 0; k < nw; k++) {
    const w = w0 + k * h;
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const o = at(i, j, k);
        const H = tAt(Hp, i, j);
        if (H !== NONE && H - w > body[o]) body[o] = H - w;
        if (i === 0 || j === 0 || k === 0 || i === nu - 1 || j === nv - 1 || k === nw - 1) body[o] = Math.max(body[o], h);
      }
  }
  for (const b of spec.bores) {
    // every node: the bore runs through the whole guide
    for (let k = 0; k < nw; k++)
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const o = at(i, j, k);
          if (body[o] > b.r + 2 * h) continue; // far outside the guide anyway
          const x = world(i, j, k);
          const qx = x[0] - b.a[0], qy = x[1] - b.a[1], qz = x[2] - b.a[2];
          const ax = qx * b.d[0] + qy * b.d[1] + qz * b.d[2];
          const f = b.r - Math.hypot(qx - ax * b.d[0], qy - ax * b.d[1], qz - ax * b.d[2]);
          if (f > body[o]) body[o] = f;
        }
  }
  for (const b of spec.access ?? []) {
    // the half-infinite channel over the tube's top
    for (let k = 0; k < nw; k++)
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const o = at(i, j, k);
          if (body[o] > b.r + 2 * h) continue;
          const x = world(i, j, k);
          const qx = x[0] - b.a[0], qy = x[1] - b.a[1], qz = x[2] - b.a[2];
          const ax = qx * b.d[0] + qy * b.d[1] + qz * b.d[2];
          const f = Math.min(b.r - Math.hypot(qx - ax * b.d[0], qy - ax * b.d[1], qz - ax * b.d[2]), ax);
          if (f > body[o]) body[o] = f;
        }
  }
  progress(0.5, 'Surface');
  // the mesher's convention: inside ⇔ s > 0 (never exactly 0: no vertex on a grid node)
  const s = new Float32Array(N);
  for (let o = 0; o < N; o++) s[o] = body[o] === 0 ? -1e-6 : -body[o];
  const origin = fromFrame(fr, 0, 0, 0);
  void origin;
  // mesh in frame coordinates (axis-aligned grid), then back to the world
  const m = await isoSurface({ nx: nu, ny: nv, nz: nw, s, origin: [u0, v0, w0], step: [h, h, h] }, (f) => progress(0.5 + 0.4 * f, 'Surface'));
  progress(0.92, 'Snapping');
  const tag = new Uint8Array(m.pos.length / 3);
  const fp = m.pos;
  // trilinear body value at a frame point (the field before the passive model and the bores)
  const bodyNoPassive = (u: number, v: number, w: number) => {
    const x = (u - u0) / h, y = (v - v0) / h, z = (w - w0) / h;
    const i = Math.min(nu - 2, Math.max(0, Math.floor(x))), j = Math.min(nv - 2, Math.max(0, Math.floor(y))), k = Math.min(nw - 2, Math.max(0, Math.floor(z)));
    const fx = x - i, fy = y - j, fz = z - k;
    const o = at(i, j, k);
    const c = [body[o], body[o + 1], body[o + nu], body[o + nu + 1], body[o + nuv], body[o + nuv + 1], body[o + nuv + nu], body[o + nuv + nu + 1]];
    return (
      c[0] * (1 - fx) * (1 - fy) * (1 - fz) + c[1] * fx * (1 - fy) * (1 - fz) + c[2] * (1 - fx) * fy * (1 - fz) + c[3] * fx * fy * (1 - fz) +
      c[4] * (1 - fx) * (1 - fy) * fz + c[5] * fx * (1 - fy) * fz + c[6] * (1 - fx) * fy * fz + c[7] * fx * fy * fz
    );
  };
  void bodyNoPassive;
  const boreLocal = spec.bores.map((b) => ({ a: toFrame(fr, b.a), d: toFrame(fr, b.d), r: b.r }));
  const accessLocal = (spec.access ?? []).map((b) => ({ a: toFrame(fr, b.a), d: toFrame(fr, b.d), r: b.r }));
  for (let v = 0; v < tag.length; v++) {
    const u = fp[v * 3], vv = fp[v * 3 + 1], w = fp[v * 3 + 2];
    // the term that holds the surface here: the passive model, a bore, or the body
    const H = terrainAt(Hp, u, vv);
    const tP = H === NONE ? -Infinity : H - w;
    let best = -1, tB = -Infinity;
    for (let b = 0; b < boreLocal.length; b++) {
      const B = boreLocal[b];
      const qx = u - B.a[0], qy = vv - B.a[1], qz = w - B.a[2];
      const ax = qx * B.d[0] + qy * B.d[1] + qz * B.d[2];
      const f = B.r - Math.hypot(qx - ax * B.d[0], qy - ax * B.d[1], qz - ax * B.d[2]);
      if (f > tB) (tB = f), (best = b);
    }
    // the drill's way in over a tube: its wall (radially) or its floor, the tube's top (axially)
    let bestA = -1, tA = -Infinity;
    for (let b = 0; b < accessLocal.length; b++) {
      const A = accessLocal[b];
      const qx = u - A.a[0], qy = vv - A.a[1], qz = w - A.a[2];
      const ax = qx * A.d[0] + qy * A.d[1] + qz * A.d[2];
      const f = Math.min(A.r - Math.hypot(qx - ax * A.d[0], qy - ax * A.d[1], qz - ax * A.d[2]), ax);
      if (f > tA) (tA = f), (bestA = b);
    }
    if (bestA >= 0 && tA > -1e-4 && tA < h && tA >= tB - 1e-6) {
      const A = accessLocal[bestA];
      const qx = u - A.a[0], qy = vv - A.a[1], qz = w - A.a[2];
      const ax = qx * A.d[0] + qy * A.d[1] + qz * A.d[2];
      const rx = qx - ax * A.d[0], ry = qy - ax * A.d[1], rz = qz - ax * A.d[2];
      const rr = Math.hypot(rx, ry, rz) || 1;
      if (A.r - rr < ax) {
        fp[v * 3] = A.a[0] + ax * A.d[0] + (rx / rr) * A.r;
        fp[v * 3 + 1] = A.a[1] + ax * A.d[1] + (ry / rr) * A.r;
        fp[v * 3 + 2] = A.a[2] + ax * A.d[2] + (rz / rr) * A.r;
      } else {
        fp[v * 3] = A.a[0] + rx;
        fp[v * 3 + 1] = A.a[1] + ry;
        fp[v * 3 + 2] = A.a[2] + rz;
      }
      tag[v] = 3;
    } else if (best >= 0 && Math.abs(tB) < h && tB >= tP - 1e-6) {
      // onto the bore's cylinder, radially
      const B = boreLocal[best];
      const qx = u - B.a[0], qy = vv - B.a[1], qz = w - B.a[2];
      const ax = qx * B.d[0] + qy * B.d[1] + qz * B.d[2];
      const rx = qx - ax * B.d[0], ry = qy - ax * B.d[1], rz = qz - ax * B.d[2];
      const rr = Math.hypot(rx, ry, rz) || 1;
      fp[v * 3] = B.a[0] + ax * B.d[0] + (rx / rr) * B.r;
      fp[v * 3 + 1] = B.a[1] + ax * B.d[1] + (ry / rr) * B.r;
      fp[v * 3 + 2] = B.a[2] + ax * B.d[2] + (rz / rr) * B.r;
      tag[v] = 2;
    } else if (tP > -Infinity && Math.abs(tP) < 0.5 * h) {
      // onto the passive model, along w (the terrain is a function of (u, v))
      fp[v * 3 + 2] = H;
      tag[v] = 1;
    }
    // never inside the passive model: a vertex the mesher put just under it (at the guide's rim,
    // where the margin, a bore or a bar meets the model) goes up onto it
    const H2 = terrainAt(Hp, fp[v * 3], fp[v * 3 + 1]);
    if (H2 !== NONE && fp[v * 3 + 2] < H2) {
      fp[v * 3 + 2] = H2;
      tag[v] = 1;
    }
  }
  // back to world coordinates
  const pos = new Float32Array(fp.length);
  for (let v = 0; v < tag.length; v++) {
    const p = fromFrame(fr, fp[v * 3], fp[v * 3 + 1], fp[v * 3 + 2]);
    pos[v * 3] = p[0];
    pos[v * 3 + 1] = p[1];
    pos[v * 3 + 2] = p[2];
  }
  progress(0.96, 'Orienting');
  orientOutward(pos, m.idx);
  progress(0.97, 'Checking');
  // loose specks (a sliver where the shell's edge meets the model, a crumb left by an edit) would
  // print as debris: pieces under DEBRIS_MM3 are left out; what remains is counted
  const parts = pieces(pos, m.idx, tag.length);
  let idx = m.idx;
  const debris = parts.filter((p) => Math.abs(p.volume) < DEBRIS_MM3);
  if (debris.length) {
    const drop = new Set(debris.map((p) => p.id));
    const keep: number[] = [];
    for (let t = 0; t < m.idx.length / 3; t++) if (!drop.has(parts.label[t])) keep.push(m.idx[t * 3], m.idx[t * 3 + 1], m.idx[t * 3 + 2]);
    idx = Uint32Array.from(keep);
  }
  const components = parts.length - debris.length;
  progress(1, 'Done');
  return { pos, idx, tag, grid: { u0, v0, w0, h, nu, nv, nw, i0, j0, f: body }, components, debris: debris.length, volumes: parts.filter((p) => Math.abs(p.volume) >= DEBRIS_MM3).map((p) => p.volume) };
}

/** A piece smaller than this (mm³) is debris, left out of the guide. */
export const DEBRIS_MM3 = 1;

/** The connected pieces of a closed mesh: per triangle its piece, and each piece's volume (mm³). */
export function pieces(pos: Float32Array, idx: Uint32Array, nv: number): { id: number; volume: number }[] & { label: Int32Array } {
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const a = find(idx[t]);
    parent[find(idx[t + 1])] = a;
    parent[find(idx[t + 2])] = a;
  }
  const ids = new Map<number, number>();
  const label = new Int32Array(idx.length / 3);
  const vol: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(idx[t]);
    let id = ids.get(r);
    if (id === undefined) ids.set(r, (id = vol.length)), vol.push(0);
    label[t / 3] = id;
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    vol[id] +=
      (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6;
  }
  return Object.assign(
    vol.map((volume, id) => ({ id, volume })),
    { label },
  );
}

/**
 * Make a closed mesh's triangles consistently oriented, facing out: neighbours across an edge get
 * opposite edge directions (one flipped where needed), then every piece whose volume comes out
 * negative is turned over. Returns how many triangles were flipped.
 */
export function orientOutward(pos: Float32Array, idx: Uint32Array): number {
  const nt = idx.length / 3;
  // the triangles at each vertex (compressed rows): an edge's triangles are those at one end that
  // also hold the other
  let nv = 0;
  for (let i = 0; i < idx.length; i++) if (idx[i] >= nv) nv = idx[i] + 1;
  const start = new Int32Array(nv + 1);
  for (let i = 0; i < idx.length; i++) start[idx[i] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv);
  const at = new Int32Array(idx.length);
  for (let i = 0; i < idx.length; i++) at[fill[idx[i]]++] = (i / 3) | 0;
  const holds = (t: number, v: number) => idx[t * 3] === v || idx[t * 3 + 1] === v || idx[t * 3 + 2] === v;
  const has = (t: number, a: number, b: number) => {
    for (let j = 0; j < 3; j++) if (idx[t * 3 + j] === a && idx[t * 3 + ((j + 1) % 3)] === b) return true;
    return false;
  };
  const flip = (t: number) => {
    const x = idx[t * 3 + 1];
    idx[t * 3 + 1] = idx[t * 3 + 2];
    idx[t * 3 + 2] = x;
  };
  const comp = new Int32Array(nt).fill(-1);
  let flips = 0;
  const pieces: number[][] = [];
  for (let s0 = 0; s0 < nt; s0++) {
    if (comp[s0] >= 0) continue;
    const id = pieces.length;
    const tris = [s0];
    comp[s0] = id;
    for (let q = 0; q < tris.length; q++) {
      const t = tris[q];
      for (let j = 0; j < 3; j++) {
        const a = idx[t * 3 + j], b = idx[t * 3 + ((j + 1) % 3)];
        for (let e = start[a]; e < start[a + 1]; e++) {
          const n = at[e];
          if (n === t || comp[n] >= 0 || !holds(n, b)) continue;
          // consistent: the neighbour runs this edge b -> a
          if (has(n, a, b)) {
            flip(n);
            flips++;
          }
          comp[n] = id;
          tris.push(n);
        }
      }
    }
    pieces.push(tris);
  }
  // outward: positive volume per piece
  for (const tris of pieces) {
    let v = 0;
    for (const t of tris) {
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      v += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
    }
    if (v < 0) for (const t of tris) flip(t), flips++;
  }
  return flips;
}

/** Connected pieces of a mesh (shared vertices). */
export function countComponents(idx: Uint32Array, nv: number): number {
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const used = new Uint8Array(nv);
  for (let t = 0; t < idx.length; t += 3) {
    const a = find(idx[t]), b = find(idx[t + 1]), c = find(idx[t + 2]);
    used[idx[t]] = used[idx[t + 1]] = used[idx[t + 2]] = 1;
    parent[b] = a;
    parent[find(c)] = a;
  }
  const roots = new Set<number>();
  for (let i = 0; i < nv; i++) if (used[i]) roots.add(find(i));
  return roots.size;
}
