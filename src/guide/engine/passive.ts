// The offset passive model from what the guide sits on (an intraoral scan, or a segment's surface):
// the undercuts blocked out along the path of insertion, the surface moved out by the offset
// (terrain.ts) – and a suggested path of insertion: the direction, close to the occlusal one, that
// leaves the least undercut to block out where the guide sits.

import { Vec3, normalize } from '../../math';
import { NONE, PathFrame, Terrain, cover, dilate, emptyTerrain, fillGaps, pathFrame, rasterize, terrainMesh, toFrame, undercutDepth } from './terrain';

export interface PassiveInput {
  /** the base mesh, world mm */
  pos: Float32Array;
  idx: Uint32Array;
  /** path of insertion: the direction the guide moves as it is seated */
  path: Vec3;
  /** clearance between guide and model (mm) */
  offset: number;
  /** grid step (mm) */
  h: number;
  /** only this part of the base (world points: its (u, v) box, padded): where the guide will be; null = all */
  region: Vec3[] | null;
}

export interface PassiveModel {
  path: Vec3;
  offset: number;
  frame: PathFrame;
  /** blocked-out (H) and offset (Hp) terrains */
  H: Terrain;
  Hp: Terrain;
  /** the offset passive model as a mesh (world), for showing it */
  mesh: { pos: Float32Array; idx: Uint32Array };
  /** per base vertex: how deep under the blockout it lies (mm) */
  undercut: Float32Array;
  /** per base triangle: 1 in an undercut (faces away from the guide, under the blockout) */
  undercutTris: Uint8Array;
  /** how much of the base's area is undercut (mm²) */
  undercutArea: number;
}

/**
 * Undercut area (mm²): triangles that face away from the guide (their normal against W, more than
 * 3°) and lie under the blockout – the surface a guide moving along the path cannot reach.
 */
export function undercutArea(pos: ArrayLike<number>, idx: ArrayLike<number>, depth: Float32Array, W: Vec3, mark?: Uint8Array, sign = facingSign(pos, idx, depth, W)): number {
  let a = 0;
  for (let k = 0; k < idx.length; k += 3) {
    const i = idx[k], j = idx[k + 1], l = idx[k + 2];
    if (depth[i] <= 0.02 && depth[j] <= 0.02 && depth[l] <= 0.02) continue;
    const ux = pos[j * 3] - pos[i * 3], uy = pos[j * 3 + 1] - pos[i * 3 + 1], uz = pos[j * 3 + 2] - pos[i * 3 + 2];
    const vx = pos[l * 3] - pos[i * 3], vy = pos[l * 3 + 1] - pos[i * 3 + 1], vz = pos[l * 3 + 2] - pos[i * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const n = Math.hypot(nx, ny, nz);
    if (!n || (sign * (nx * W[0] + ny * W[1] + nz * W[2])) / n > -0.05) continue;
    a += n / 2;
    if (mark) mark[k / 3] = 1;
  }
  return a;
}

/**
 * +1 when the mesh's triangles face out the usual way, −1 when its winding is turned over (some
 * exports): the surface a guide meets first along the path faces the guide when they face out.
 */
export function facingSign(pos: ArrayLike<number>, idx: ArrayLike<number>, depth: Float32Array, W: Vec3): 1 | -1 {
  let s = 0;
  for (let k = 0; k < idx.length; k += 3) {
    const i = idx[k], j = idx[k + 1], l = idx[k + 2];
    if (depth[i] > 0.02 || depth[j] > 0.02 || depth[l] > 0.02) continue;
    const ux = pos[j * 3] - pos[i * 3], uy = pos[j * 3 + 1] - pos[i * 3 + 1], uz = pos[j * 3 + 2] - pos[i * 3 + 2];
    const vx = pos[l * 3] - pos[i * 3], vy = pos[l * 3 + 1] - pos[i * 3 + 1], vz = pos[l * 3 + 2] - pos[i * 3 + 2];
    s += (uy * vz - uz * vy) * W[0] + (uz * vx - ux * vz) * W[1] + (ux * vy - uy * vx) * W[2];
  }
  return s >= 0 ? 1 : -1;
}

/** The (u, v) box of the region (or of the whole base), padded. */
function boxOf(fr: PathFrame, pos: ArrayLike<number>, region: Vec3[] | null, pad: number) {
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  const take = (p: Vec3) => {
    const q = toFrame(fr, p);
    u0 = Math.min(u0, q[0]);
    u1 = Math.max(u1, q[0]);
    v0 = Math.min(v0, q[1]);
    v1 = Math.max(v1, q[1]);
  };
  if (region && region.length) region.forEach(take);
  else for (let i = 0; i < pos.length; i += 3) take([pos[i], pos[i + 1], pos[i + 2]]);
  return { u0: u0 - pad, v0: v0 - pad, u1: u1 + pad, v1: v1 + pad };
}

/** Only the triangles with a corner inside the (u, v) box. */
function cropTo(fr: PathFrame, pos: Float32Array, idx: Uint32Array, b: { u0: number; v0: number; u1: number; v1: number }): Uint32Array {
  const keep = new Uint8Array(pos.length / 3);
  for (let i = 0; i < keep.length; i++) {
    const q = toFrame(fr, pos, i * 3);
    keep[i] = q[0] >= b.u0 && q[0] <= b.u1 && q[1] >= b.v0 && q[1] <= b.v1 ? 1 : 0;
  }
  const out: number[] = [];
  for (let k = 0; k < idx.length; k += 3) if (keep[idx[k]] || keep[idx[k + 1]] || keep[idx[k + 2]]) out.push(idx[k], idx[k + 1], idx[k + 2]);
  return Uint32Array.from(out);
}

/** Build the offset passive model. `progress`: share done. */
export function passiveModel(inp: PassiveInput, progress: (f: number, stage: string) => void = () => {}): PassiveModel {
  const path = normalize(inp.path);
  const fr = pathFrame(path);
  const b = boxOf(fr, inp.pos, inp.region, 6);
  const idx = inp.region ? cropTo(fr, inp.pos, inp.idx, b) : inp.idx;
  if (!idx.length) throw new Error('The model the guide sits on has nothing where the guide goes.');
  progress(0.05, 'Blocking out undercuts');
  let H = rasterize(emptyTerrain(b.u0, b.v0, b.u1, b.v1, inp.h), inp.pos, idx, fr);
  // small gaps of the scan closed (a guide never hangs over a hole); its edge left as it is. Before
  // the covering: a filled node takes its lowest neighbour, and a cell it makes steep must be lifted
  // over the scan like any other (filled after, such a cell dipped under the scan by a wall's height)
  H = fillGaps(H, 0.6);
  progress(0.35, 'Covering the model');
  cover(H, inp.pos, idx, fr);
  progress(0.55, 'Moving the surface out by the offset');
  const Hp = dilate(H, inp.offset);
  progress(0.8, 'Undercuts');
  const undercut = undercutDepth(H, inp.pos, fr);
  const undercutTris = new Uint8Array(inp.idx.length / 3);
  // (marks by the triangles of the whole base: the cropped list is a subset of them)
  const sign = facingSign(inp.pos, idx, undercut, fr.W);
  const area = undercutArea(inp.pos, inp.region ? idx : inp.idx, undercut, fr.W, undefined, sign);
  undercutArea(inp.pos, inp.idx, undercut, fr.W, undercutTris, sign);
  progress(0.9, 'Mesh');
  // closed down to below the scan's lowest point where the guide goes (no open edges hanging off the teeth)
  let floor = Infinity;
  for (let k = 0; k < idx.length; k++) floor = Math.min(floor, toFrame(fr, inp.pos, idx[k] * 3)[2]);
  const mesh = terrainMesh(Hp, fr, floor - 0.5);
  progress(1, 'Done');
  return { path, offset: inp.offset, frame: fr, H, Hp, mesh, undercut, undercutTris, undercutArea: area };
}

/**
 * A path of insertion to suggest: among directions within 25° of `start` (the occlusal direction
 * into the jaw), the one with the least undercut area of the base where the guide sits – ties go to
 * the one closest to `start`. Evaluated on a coarse grid (0.4 mm).
 */
export function suggestPath(pos: Float32Array, idx: Uint32Array, start: Vec3, region: Vec3[] | null): { path: Vec3; area: number; startArea: number } {
  const s = normalize(start);
  const [e1, e2] = (() => {
    const a = Math.abs(s[2]) < 0.9 ? normalize([s[1], -s[0], 0]) : normalize([0, s[2], -s[1]]);
    const b: Vec3 = [s[1] * a[2] - s[2] * a[1], s[2] * a[0] - s[0] * a[2], s[0] * a[1] - s[1] * a[0]];
    return [a, b];
  })();
  const evalDir = (d: Vec3) => {
    const fr = pathFrame(d);
    const b = boxOf(fr, pos, region, 3);
    const tri = region ? cropTo(fr, pos, idx, b) : idx;
    const H = rasterize(emptyTerrain(b.u0, b.v0, b.u1, b.v1, 0.4), pos, tri, fr);
    return undercutArea(pos, tri, undercutDepth(H, pos, fr), fr.W);
  };
  const startArea = evalDir(s);
  let best = { path: s, area: startArea, tilt: 0 };
  for (const tilt of [5, 10, 15, 20, 25]) {
    const t = (tilt * Math.PI) / 180;
    for (let k = 0; k < 12; k++) {
      const a = (2 * Math.PI * k) / 12;
      const d = normalize([
        s[0] * Math.cos(t) + Math.sin(t) * (Math.cos(a) * e1[0] + Math.sin(a) * e2[0]),
        s[1] * Math.cos(t) + Math.sin(t) * (Math.cos(a) * e1[1] + Math.sin(a) * e2[1]),
        s[2] * Math.cos(t) + Math.sin(t) * (Math.cos(a) * e1[2] + Math.sin(a) * e2[2]),
      ]);
      const area = evalDir(d);
      // clearly better (5 % and 1 mm² less) to move away from the occlusal direction
      if (area < best.area * 0.95 - 1) best = { path: d, area, tilt };
    }
  }
  return { path: best.path, area: best.area, startArea };
}

/**
 * The undercuts along a path, quickly (while the path is dragged): the base's triangles under the
 * surface a coarse (0.4 mm) grid sees along it, facing away from the guide. The passive model's own
 * undercuts replace these once it is made.
 */
export function quickUndercuts(pos: Float32Array, idx: Uint32Array, path: Vec3, h = 0.4): { tris: Uint8Array; area: number } {
  const fr = pathFrame(normalize(path));
  const b = boxOf(fr, pos, null, 2);
  const H = rasterize(emptyTerrain(b.u0, b.v0, b.u1, b.v1, h), pos, idx, fr);
  const tris = new Uint8Array(idx.length / 3);
  const area = undercutArea(pos, idx, undercutDepth(H, pos, fr), fr.W, tris);
  return { tris, area };
}

export { NONE };
