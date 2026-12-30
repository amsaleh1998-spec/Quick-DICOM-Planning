// The guide as a field on a 3D grid, and its mesh.
//
// Everything is in the path frame (u, v across the path of insertion, w along it towards the
// guide) on a grid whose (u, v) nodes are the passive model's terrain samples. The field is < 0
// inside the guide and close to a distance, so parts can be blended with smooth unions (rounded
// fillets where they meet). It is built in this order, so the rules hold by construction:
//
//   support = contact surfaces (frame guide) or the shell inside its margin – an even layer over
//             the passive model, its outer surface smoothed, its border rounded
//   support ∪ bars that hold no housing, − inspection windows, ∪ bars that hold a housing
//   ∪ freeform additions, − freeform removals, smoothed where asked
//   ∪ housings: a collar of a set wall round each tube, down to the model, flat on top, blended in
//   solid = that − passive model              (never enters it; its fitting surface lies on it)
//   solid = solid − bores and drill channels  (last: always clear, true cylinders)
//
// The passive model's term is w − Hp(u, v): exactly linear along every grid edge (Hp is bilinear
// between the nodes), so the mesher puts fitting-surface vertices on it; they are snapped to it
// exactly afterwards, as bore vertices are projected onto their cylinders and a housing's top onto
// its plane. The free surface is then smoothed (Taubin, clamped out of the model and the bores) and
// the mesh reduced (decimate.ts) without moving any of the exact vertices.

import type { Vec3 } from '../../math';
import { isoSurface } from '../../stl';
import { compact, decimate } from './decimate';
import { taubin } from './mesh';
import type { MarginPoint } from './margin';
import { Grid2, maskDistance, polygonDistance } from './sdf2d';
import { NONE, PathFrame, Terrain, fromFrame, terrainAt, toFrame } from './terrain';

export { polygonDistance } from './sdf2d';

/** A tube along unit `d` from `a` (its bottom centre), `h` long, outer radius `r`; its housing a collar `wall` thick round it. */
export interface CylSpec {
  a: Vec3;
  d: Vec3;
  h: number;
  r: number;
  /** the housing's wall round the tube (mm); 0 or none: the tube alone */
  wall?: number;
}
/** A bore or drill channel: the infinite cylinder of radius `r` around the line a + t d. */
export interface BoreSpec {
  a: Vec3;
  d: Vec3;
  r: number;
  /** what seat it is (a library sleeve's, or a custom bore of its Ø): its export offset is looked up by this */
  key?: string;
}
/** A flat bar: a rounded rectangle `width` × `height` swept along a centreline (frame u, v, w). */
export interface BarSpec {
  pts: [number, number, number][];
  width: number;
  height: number;
  /** it holds a housing: inspection windows never cut it */
  holds?: boolean;
}
/** A freeform stroke: spheres of radius `r` along `pts` (world). */
export interface StrokeSpec {
  mode: 'add' | 'remove' | 'smooth';
  pts: Vec3[];
  r: number;
}

export interface GuideSpec {
  kind: 'frame' | 'shell';
  /** grid step (mm) – the terrain's */
  h: number;
  /** frame guide: its contact surfaces, a mask over the passive model's nodes (1: covered), and their thickness */
  contact: Uint8Array | null;
  contactThickness: number;
  /** per node of the contact: the lowest the guide may reach there (a tooth's: its top less the depth; NONE: no floor) */
  contactLevel?: Float32Array | null;
  /** shell guide: its margin, closed – (u, v) and w, its level there (NONE: the model's height at the point); its thickness */
  margin: MarginPoint[] | null;
  thickness: number;
  bars: BarSpec[];
  /** inspection windows: a mask over the passive model's nodes (1: open) */
  windows: Uint8Array | null;
  tubes: CylSpec[];
  bores: BoreSpec[];
  /** the drill's way in: from each tube's top (a), along d away from the jaw, a channel of radius r kept clear */
  access?: BoreSpec[];
  strokes: StrokeSpec[];
  /** smoothing of the free surface (Taubin iteration pairs; default 8) */
  smooth?: number;
  /** mesh reduction: largest deviation of the free surface (mm) and the most triangles (0: no limit); null: none */
  reduce?: { tol: number; target: number } | null;
}

export interface GuideMesh {
  pos: Float32Array;
  idx: Uint32Array;
  /** per vertex: 1 on the fitting surface (snapped onto the passive model), 2 on a bore, 3 on a drill's way in over a tube, 4 on a housing's flat top, 0 elsewhere */
  tag: Uint8Array;
}

/**
 * Default reduction: the free surface within 0.03 mm of what was built (finer than a resin printer
 * resolves: its pixels are 0.035–0.05 mm), and no more than 200 000 triangles (a 10 MB binary STL,
 * which every slicer loads and slices at once: they take meshes of millions) – over that, the
 * tolerance is doubled until it fits (a whole-arch shell needs it; a guide over a few teeth does not).
 */
export const REDUCE = { tol: 0.03, target: 200_000 };

// ---- distances ---------------------------------------------------------------------------------

function segDist(px: number, py: number, pz: number, a: Vec3, b: Vec3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const qx = px - a[0], qy = py - a[1], qz = pz - a[2];
  const L = dx * dx + dy * dy + dz * dz;
  const t = L > 0 ? Math.max(0, Math.min(1, (qx * dx + qy * dy + qz * dz) / L)) : 0;
  return Math.hypot(qx - t * dx, qy - t * dy, qz - t * dz);
}

/** Smooth union of two distances (polynomial, blend radius k). */
export function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}
/** Smooth difference: a with b taken away (rounded edges of radius ~k). */
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** Intersection of two distances with the edge between them rounded (radius r). */
function roundedAnd(a: number, b: number, r: number): number {
  const x = Math.max(a + r, 0), y = Math.max(b + r, 0);
  return Math.hypot(x, y) + Math.min(Math.max(a + r, b + r), 0) - r;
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
}

/** How far a tube's housing reaches down its axis below the tube (to just under the model; ≤ 15 mm). */
function housingDepth(t: CylSpec, fr: PathFrame, Hp: Terrain): number {
  for (let s = 0; s <= 15; s += 0.2) {
    const q = toFrame(fr, [t.a[0] - t.d[0] * s, t.a[1] - t.d[1] * s, t.a[2] - t.d[2] * s]);
    const H = terrainAt(Hp, q[0], q[1]);
    if (H !== NONE && q[2] <= H) return s + 0.5;
  }
  return 0;
}

/** The (u, v) box of a node mask over the terrain's grid. */
function maskBox(m: Uint8Array, T: Terrain): [number, number, number, number] | null {
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (let o = 0; o < m.length; o++) {
    if (!m[o]) continue;
    const i = o % T.nu, j = (o - i) / T.nu;
    i0 = Math.min(i0, i);
    i1 = Math.max(i1, i);
    j0 = Math.min(j0, j);
    j1 = Math.max(j1, j);
  }
  return Number.isFinite(i0) ? [T.u0 + i0 * T.h, T.v0 + j0 * T.h, T.u0 + i1 * T.h, T.v0 + j1 * T.h] : null;
}

/** Frame coordinates of the corners of everything, padded. */
function boundsOf(spec: GuideSpec, fr: PathFrame, Hp: Terrain, depth: number[]): { lo: Vec3; hi: Vec3 } {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const addF = (q: ArrayLike<number>, r: number) => {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], q[k] - r);
      hi[k] = Math.max(hi[k], q[k] + r);
    }
  };
  const add = (p: Vec3, r: number) => addF(toFrame(fr, p), r);
  const addUV = (u: number, v: number, r: number) => {
    lo[0] = Math.min(lo[0], u - r);
    hi[0] = Math.max(hi[0], u + r);
    lo[1] = Math.min(lo[1], v - r);
    hi[1] = Math.max(hi[1], v + r);
  };
  spec.tubes.forEach((t, n) => {
    const R = t.r + (t.wall ?? 0) + 1.5;
    add([t.a[0] - t.d[0] * depth[n], t.a[1] - t.d[1] * depth[n], t.a[2] - t.d[2] * depth[n]], R);
    add([t.a[0] + t.d[0] * t.h, t.a[1] + t.d[1] * t.h, t.a[2] + t.d[2] * t.h], R);
  });
  for (const b of spec.bars) for (const p of b.pts) addF(p, Math.max(b.width, b.height) / 2 + 1);
  for (const s of spec.strokes) if (s.mode === 'add') for (const p of s.pts) add(p, s.r);
  // (a skin reaches its thickness and a little beyond its patch)
  for (const [u, v] of spec.margin ?? []) addUV(u, v, spec.thickness + 1.5);
  const cb = spec.contact ? maskBox(spec.contact, Hp) : null;
  if (cb) addUV(cb[0], cb[1], spec.contactThickness + 1.5), addUV(cb[2], cb[3], spec.contactThickness + 1.5);
  // the terrain under all that: its highest point + the thicknesses, its lowest point
  const t = Math.max(spec.thickness, spec.contactThickness) + 0.5;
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

export interface BuiltGuideMesh extends GuideMesh {
  grid: Grid;
  components: number;
  debris: number;
  volumes: number[];
  /** triangles straight from the mesher, before reduction */
  rawTriangles: number;
}

/**
 * Build the guide: its field on the grid and the mesh of its surface (closed, outward normals),
 * snapped exactly onto the passive model, the bores and the housings' tops, smoothed and reduced.
 * `progress`: share done.
 */
export async function buildGuide(spec: GuideSpec, fr: PathFrame, Hp: Terrain, progress: (f: number, stage: string) => void = () => {}): Promise<BuiltGuideMesh> {
  const h = Hp.h;
  const depth = spec.tubes.map((t) => housingDepth(t, fr, Hp));
  const { lo, hi } = boundsOf(spec, fr, Hp, depth);
  if (!Number.isFinite(lo[0]) || !Number.isFinite(lo[2])) throw new Error('Nothing to build the guide from: add tubes, contact surfaces or a margin, over the model.');
  // grid nodes on the terrain's (u, v) nodes, with a layer of padding outside
  const i0 = Math.floor((lo[0] - Hp.u0) / h) - 2, j0 = Math.floor((lo[1] - Hp.v0) / h) - 2;
  const nu = Math.ceil((hi[0] - Hp.u0) / h) + 3 - i0, nv = Math.ceil((hi[1] - Hp.v0) / h) + 3 - j0;
  // (layers half a step off whole multiples of h: a flat model at a round height – the calibration
  // piece's – would otherwise lie on a layer of nodes, and the mesher make slivers of it)
  const w0 = Math.floor(lo[2] / h) * h - 2 * h + 0.37 * h;
  const nw = Math.ceil((hi[2] - w0) / h) + 3;
  if (nu * nv * nw > 60e6) throw new Error('The guide is too large for this grid – use a coarser grid (Settings).');
  const u0 = Hp.u0 + i0 * h, v0 = Hp.v0 + j0 * h;
  const N = nu * nv * nw;
  const nuv = nu * nv;
  const body = new Float32Array(N).fill(1e3);
  const at = (i: number, j: number, k: number) => i + j * nu + k * nuv;
  // a terrain-grid array at a grid column
  const tAt = (A: ArrayLike<number>, i: number, j: number, none: number) => {
    const ii = i + i0, jj = j + j0;
    return ii < 0 || jj < 0 || ii >= Hp.nu || jj >= Hp.nv ? none : A[ii + jj * Hp.nu];
  };
  const g2: Grid2 = { u0: Hp.u0, v0: Hp.v0, h, nu: Hp.nu, nv: Hp.nv };
  progress(0.02, 'Preparing');

  // a node box (grid indices) around frame-space bounds
  const box = (blo: ArrayLike<number>, bhi: ArrayLike<number>) => ({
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

  // ---- the support: a skin of even thickness over a patch of the model, its border rounded ----
  // Every point within the thickness of the patch (exact distances to dense samples of the model's
  // surface in the patch – between nodes the terrain is bilinear, steep cells sampled finer), above
  // the model: its outer surface is the patch moved out by the thickness, its border a round edge.
  // Its floor: the lowest point of the patch nearby – it never reaches below where the patch ends
  // (a steep tooth wall is cut across there, cleanly).
  const scratch = new Float32Array(N);
  const skin = (patch: Float32Array, level: Float32Array, thick: number) => {
    const Rb = thick + 1;
    const D = scratch;
    D.fill(Rb);
    const { nu: tu, nv: tv, H: TH } = Hp;
    const colH = new Float32Array(nuv);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) colH[i + j * nu] = tAt(TH, i, j, NONE);
    const update = (pu: number, pv: number, pw: number) => {
      const ia = Math.max(0, Math.ceil((pu - Rb - u0) / h)), ib = Math.min(nu - 1, Math.floor((pu + Rb - u0) / h));
      const ja = Math.max(0, Math.ceil((pv - Rb - v0) / h)), jb = Math.min(nv - 1, Math.floor((pv + Rb - v0) / h));
      for (let j = ja; j <= jb; j++) {
        const dv = v0 + j * h - pv;
        for (let i = ia; i <= ib; i++) {
          const du = u0 + i * h - pu;
          const r2 = Rb * Rb - du * du - dv * dv;
          if (r2 <= 0) continue;
          const dw = Math.sqrt(r2);
          const c = i + j * nu;
          const lo = Math.max(pw - dw, colH[c] - h);
          const ka = Math.max(0, Math.ceil((lo - w0) / h)), kb = Math.min(nw - 1, Math.floor((pw + dw - w0) / h));
          const q = du * du + dv * dv;
          for (let k = ka; k <= kb; k++) {
            const dz = w0 + k * h - pw;
            const d = Math.sqrt(q + dz * dz);
            const o = c + k * nuv;
            if (d < D[o]) D[o] = d;
          }
        }
      }
    };
    // the patch's samples, cell by cell
    const ci0 = Math.max(0, i0 - 1), ci1 = Math.min(tu - 2, i0 + nu), cj0 = Math.max(0, j0 - 1), cj1 = Math.min(tv - 2, j0 + nv);
    for (let j = cj0; j <= cj1; j++)
      for (let i = ci0; i <= ci1; i++) {
        const o = i + j * tu;
        const m00 = patch[o], m10 = patch[o + 1], m01 = patch[o + tu], m11 = patch[o + tu + 1];
        if (m00 < 0.5 && m10 < 0.5 && m01 < 0.5 && m11 < 0.5) continue;
        const z00 = TH[o], z10 = TH[o + 1], z01 = TH[o + tu], z11 = TH[o + tu + 1];
        if (z00 === NONE || z10 === NONE || z01 === NONE || z11 === NONE) continue;
        const na = Math.min(16, Math.max(1, Math.ceil(Math.max(Math.abs(z10 - z00), Math.abs(z11 - z01)) / 0.25)));
        const nb = Math.min(16, Math.max(1, Math.ceil(Math.max(Math.abs(z01 - z00), Math.abs(z11 - z10)) / 0.25)));
        for (let b = 0; b <= nb; b++)
          for (let a = 0; a <= na; a++) {
            // (each cell its own samples, its far edges left to its neighbours)
            if ((a === na && i < ci1) || (b === nb && j < cj1)) continue;
            const fa = a / na, fb = b / nb;
            const m = (m00 * (1 - fa) + m10 * fa) * (1 - fb) + (m01 * (1 - fa) + m11 * fa) * fb;
            if (m < 0.5) continue;
            const z = (z00 * (1 - fa) + z10 * fa) * (1 - fb) + (z01 * (1 - fa) + z11 * fa) * fb;
            update(Hp.u0 + (i + fa) * h, Hp.v0 + (j + fb) * h, z);
          }
      }
    // its outer surface smoothed: the distances blurred (a crease where the offsets of two cusps meet
    // is filled), but never by more than 0.12 mm and never thinner – the thickness stays even
    const Db = blur3(D, nu, nv, nw, 0.7 / h, Rb);
    for (let o = 0; o < N; o++) if (D[o] < Rb) D[o] = Math.max(Math.min(Db[o], D[o]), D[o] - 0.12);
    // the floor: the lowest point of the patch within the thickness (a disc round each column)
    const R = Math.max(1, Math.round((thick + 0.4) / h));
    const disc: number[] = [];
    for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) if (di * di + dj * dj <= R * R) disc.push(di, dj);
    const F = new Float32Array(tu * tv).fill(Infinity);
    for (let jj = Math.max(0, j0); jj < Math.min(tv, j0 + nv); jj++)
      for (let ii = Math.max(0, i0); ii < Math.min(tu, i0 + nu); ii++) {
        let m = Infinity;
        for (let q = 0; q < disc.length; q += 2) {
          const x = ii + disc[q], y = jj + disc[q + 1];
          if (x < 0 || y < 0 || x >= tu || y >= tv) continue;
          const o = x + y * tu;
          if (patch[o] >= 0.5 && TH[o] !== NONE && level[o] < m) m = level[o];
        }
        F[ii + jj * tu] = m;
      }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const fl = tAt(F, i, j, Infinity);
        if (fl === Infinity) continue; // (no patch near: nothing here)
        for (let k = 0; k < nw; k++) {
          const o = at(i, j, k);
          if (D[o] >= Rb) continue;
          const f = roundedAnd(D[o] - thick, fl - (w0 + k * h), 0.5);
          if (f < body[o]) body[o] = f;
        }
      }
  };
  if (spec.kind === 'shell' && spec.margin && spec.margin.length >= 3) {
    progress(0.05, 'Shell');
    const sp = shellPatch(spec.margin, Hp, [i0, j0, i0 + nu, j0 + nv]);
    skin(sp.patch, sp.level, spec.thickness);
  }
  if (spec.contact && spec.contactThickness > 0) {
    progress(0.05, 'Contact surfaces');
    skin(Float32Array.from(spec.contact), spec.contactLevel ?? Float32Array.from(Hp.H), spec.contactThickness);
  }

  // ---- bars: rounded rectangles swept along their centrelines ----
  const bars = (list: BarSpec[], k: number) => {
    if (!list.length) return;
    scratch.fill(1e3);
    const all = { ia: nu, ib: -1, ja: nv, jb: -1, ka: nw, kb: -1 };
    for (const bar of list) {
      const W = bar.width / 2, Hh = bar.height / 2, rc = 0.42 * Math.min(bar.width, bar.height);
      for (let s = 0; s + 1 < bar.pts.length; s++) {
        const p = bar.pts[s], q = bar.pts[s + 1];
        let ex = q[0] - p[0], ey = q[1] - p[1], ez = q[2] - p[2];
        const L = Math.hypot(ex, ey, ez);
        if (L < 1e-6) continue;
        (ex /= L), (ey /= L), (ez /= L);
        // up: w made square to the bar; side: across it
        let ux = -ez * ex, uy = -ez * ey, uz = 1 - ez * ez;
        const ul = Math.hypot(ux, uy, uz) || 1;
        (ux /= ul), (uy /= ul), (uz /= ul);
        const sx = ey * uz - ez * uy, sy = ez * ux - ex * uz, sz = ex * uy - ey * ux;
        const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2, mz = (p[2] + q[2]) / 2;
        const hl = L / 2 + rc; // (segments overlap: no notches where the bar bends)
        const ext = Math.max(W, Hh) + hl + h;
        const b = box([mx - ext, my - ext, mz - ext], [mx + ext, my + ext, mz + ext]);
        all.ia = Math.min(all.ia, b.ia);
        all.ib = Math.max(all.ib, b.ib);
        all.ja = Math.min(all.ja, b.ja);
        all.jb = Math.max(all.jb, b.jb);
        all.ka = Math.min(all.ka, b.ka);
        all.kb = Math.max(all.kb, b.kb);
        for (let kk = b.ka; kk <= b.kb; kk++)
          for (let j = b.ja; j <= b.jb; j++)
            for (let i = b.ia; i <= b.ib; i++) {
              const dx = u0 + i * h - mx, dy = v0 + j * h - my, dz = w0 + kk * h - mz;
              const qa = Math.abs(dx * ex + dy * ey + dz * ez) - (hl - rc);
              const qs = Math.abs(dx * sx + dy * sy + dz * sz) - (W - rc);
              const qu = Math.abs(dx * ux + dy * uy + dz * uz) - (Hh - rc);
              const f = Math.hypot(Math.max(qa, 0), Math.max(qs, 0), Math.max(qu, 0)) + Math.min(Math.max(qa, qs, qu), 0) - rc;
              const o = at(i, j, kk);
              if (f < scratch[o]) scratch[o] = f;
            }
      }
    }
    for (let kk = all.ka; kk <= all.kb; kk++)
      for (let j = all.ja; j <= all.jb; j++)
        for (let i = all.ia; i <= all.ib; i++) {
          const o = at(i, j, kk);
          body[o] = smin(body[o], scratch[o], k);
        }
  };
  progress(0.15, 'Connectors');
  bars(spec.bars.filter((b) => !b.holds), 0.8);
  // ---- inspection windows: openings through what is there so far, their edges rounded ----
  if (spec.windows) {
    const sd = maskDistance(spec.windows, g2, 0.4);
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const d = tAt(sd, i, j, 1e3);
        if (d > 1) continue;
        for (let k = 0; k < nw; k++) {
          const o = at(i, j, k);
          body[o] = smax(body[o], -d, 0.5);
        }
      }
  }
  bars(spec.bars.filter((b) => b.holds), 0.8);

  // ---- freeform: additions and removals in their order, then smoothing where asked ----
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
  for (const s of spec.strokes) {
    if (s.mode === 'add') sweep(s.pts, s.r, (o, d) => d < body[o] && (body[o] = d));
    else if (s.mode === 'remove') sweep(s.pts, s.r, (o, d) => -d > body[o] && (body[o] = -d));
  }
  const smoothStrokes = spec.strokes.filter((s) => s.mode === 'smooth');
  if (smoothStrokes.length) {
    const mask = new Uint8Array(N);
    for (const s of smoothStrokes) sweep(s.pts, s.r, (o, d) => d <= 0 && (mask[o] = 1));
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

  // ---- housings: after the edits, so nothing fills, moves or deforms them ----
  progress(0.3, 'Housings');
  const tubesF = spec.tubes.map((t, n) => {
    const wall = t.wall ?? 0;
    return { A: toFrame(fr, t.a), D: toFrame(fr, t.d), h: t.h, r: t.r, R: t.r + wall, wall, depth: depth[n], k: wall > 0 ? 1.2 : 0, re: wall > 0 ? Math.min(0.5, 0.5 * wall) : 0 };
  });
  for (const t of tubesF) {
    const top = [t.A[0] + t.D[0] * t.h, t.A[1] + t.D[1] * t.h, t.A[2] + t.D[2] * t.h];
    const bot = [t.A[0] - t.D[0] * t.depth, t.A[1] - t.D[1] * t.depth, t.A[2] - t.D[2] * t.depth];
    const ext = t.R + t.k + 5;
    const b = box([Math.min(top[0], bot[0]) - ext, Math.min(top[1], bot[1]) - ext, Math.min(top[2], bot[2]) - ext], [Math.max(top[0], bot[0]) + ext, Math.max(top[1], bot[1]) + ext, Math.max(top[2], bot[2]) + ext]);
    const mid = (t.h - t.depth) / 2, half = (t.h + t.depth) / 2;
    for (let k = b.ka; k <= b.kb; k++)
      for (let j = b.ja; j <= b.jb; j++)
        for (let i = b.ia; i <= b.ib; i++) {
          const qx = u0 + i * h - t.A[0], qy = v0 + j * h - t.A[1], qz = w0 + k * h - t.A[2];
          const ax = qx * t.D[0] + qy * t.D[1] + qz * t.D[2];
          const rad = Math.hypot(qx - ax * t.D[0], qy - ax * t.D[1], qz - ax * t.D[2]);
          const o = at(i, j, k);
          // the collar: a cylinder with its top edge rounded
          const a = rad - t.R, c = Math.abs(ax - mid) - half;
          const fH = t.re > 0 ? roundedAnd(a, c, t.re) : Math.max(a, c);
          let f = smin(body[o], fH, t.k);
          // the tube itself (exact), and nothing over the top's plane round it: the top stays flat
          f = Math.min(f, Math.max(rad - t.r, Math.abs(ax - t.h / 2) - t.h / 2));
          // (a cone rising at 45° from the top's rim: what stands higher round it is chamfered down to it)
          f = Math.max(f, ax - t.h - Math.max(0, rad - t.R - 0.2));
          body[o] = f;
        }
  }

  progress(0.4, 'Passive model');
  // never inside the passive model; bores and drill channels clear; the grid's border outside
  for (let k = 0; k < nw; k++) {
    const w = w0 + k * h;
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const o = at(i, j, k);
        const H = tAt(Hp.H, i, j, NONE);
        if (H !== NONE && H - w > body[o]) body[o] = H - w;
        if (i === 0 || j === 0 || k === 0 || i === nu - 1 || j === nv - 1 || k === nw - 1) body[o] = Math.max(body[o], h);
      }
  }
  const boreLocal = spec.bores.map((b) => ({ a: toFrame(fr, b.a), d: toFrame(fr, b.d), r: b.r }));
  const accessLocal = (spec.access ?? []).map((b) => ({ a: toFrame(fr, b.a), d: toFrame(fr, b.d), r: b.r }));
  const cutCyl = (B: { a: Vec3; d: Vec3; r: number }, half: boolean) => {
    for (let k = 0; k < nw; k++)
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const o = at(i, j, k);
          if (body[o] > B.r + 2 * h) continue; // far outside the guide anyway
          const qx = u0 + i * h - B.a[0], qy = v0 + j * h - B.a[1], qz = w0 + k * h - B.a[2];
          const ax = qx * B.d[0] + qy * B.d[1] + qz * B.d[2];
          let f = B.r - Math.hypot(qx - ax * B.d[0], qy - ax * B.d[1], qz - ax * B.d[2]);
          if (half) f = Math.min(f, ax);
          if (f > body[o]) body[o] = f;
        }
  };
  for (const B of boreLocal) cutCyl(B, false);
  for (const B of accessLocal) cutCyl(B, true);

  progress(0.5, 'Surface');
  // the mesher's convention: inside ⇔ s > 0 (never exactly 0: no vertex on a grid node)
  const s = scratch;
  for (let o = 0; o < N; o++) s[o] = body[o] === 0 ? -1e-6 : -body[o];
  // mesh in frame coordinates (axis-aligned grid)
  const m = await isoSurface({ nx: nu, ny: nv, nz: nw, s, origin: [u0, v0, w0], step: [h, h, h] }, (f) => progress(0.5 + 0.25 * f, 'Surface'));
  progress(0.76, 'Snapping');
  let tag: Uint8Array = new Uint8Array(m.pos.length / 3);
  let fp: Float32Array = m.pos;
  for (let v = 0; v < tag.length; v++) {
    const u = fp[v * 3], vv = fp[v * 3 + 1], w = fp[v * 3 + 2];
    // the term that holds the surface here: the passive model, a bore, a drill channel, a housing's top, or the body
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
    } else {
      // a housing's flat top: onto its plane, along the axis
      for (const t of tubesF) {
        if (t.wall <= 0) continue;
        const qx = u - t.A[0], qy = vv - t.A[1], qz = w - t.A[2];
        const ax = qx * t.D[0] + qy * t.D[1] + qz * t.D[2];
        if (Math.abs(ax - t.h) > 0.5 * h) continue;
        const rad = Math.hypot(qx - ax * t.D[0], qy - ax * t.D[1], qz - ax * t.D[2]);
        if (rad < t.r - 1e-3 || rad > t.R - t.re + 0.5 * h) continue;
        const dd = t.h - ax;
        fp[v * 3] += dd * t.D[0];
        fp[v * 3 + 1] += dd * t.D[1];
        fp[v * 3 + 2] += dd * t.D[2];
        tag[v] = 4;
        break;
      }
    }
    // never inside the passive model: a vertex the mesher put just under it (at the guide's rim,
    // where the margin, a bore or a bar meets the model) goes up onto it
    // (and where a bore meets the model – a tilted one's rim – the point on both: out of the bore
    // radially and up onto the model, in turn, till it sits on both)
    for (let it = 0; it < 6; it++) {
      const H2 = terrainAt(Hp, fp[v * 3], fp[v * 3 + 1]);
      if (H2 === NONE || fp[v * 3 + 2] >= H2) break;
      fp[v * 3 + 2] = H2;
      tag[v] = 1;
      for (const B of boreLocal) pushOut(fp, v * 3, B, false);
      for (const B of accessLocal) pushOut(fp, v * 3, B, true);
    }
  }
  let idx: Uint32Array = m.idx;
  const rawTriangles = idx.length / 3;
  // loose specks (a sliver where the border meets the model, a crumb left by an edit) would print
  // as debris: pieces under DEBRIS_MM3 are left out
  orientOutward(fp, idx);
  let parts = pieces(fp, idx, tag.length);
  const debris = parts.filter((p) => Math.abs(p.volume) < DEBRIS_MM3);
  if (debris.length) {
    const drop = new Set(debris.map((p) => p.id));
    const keep: number[] = [];
    for (let t = 0; t < idx.length / 3; t++) if (!drop.has(parts.label[t])) keep.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
    idx = Uint32Array.from(keep);
  }
  // ---- smoothing of the free surface: the exact vertices stay; nothing goes into the model or a bore ----
  const smoothN = spec.smooth ?? 8;
  if (smoothN > 0) {
    progress(0.8, 'Smoothing');
    const fixed = new Uint8Array(tag.length);
    for (let v = 0; v < tag.length; v++) fixed[v] = tag[v] ? 1 : 0;
    const clampTo = (P: Float32Array, v: number) => {
      const o = v * 3;
      for (const B of boreLocal) pushOut(P, o, B, false);
      for (const B of accessLocal) pushOut(P, o, B, true);
      const H = terrainAt(Hp, P[o], P[o + 1]);
      if (H !== NONE && P[o + 2] < H) P[o + 2] = H;
    };
    taubin(fp, idx, smoothN, { fixed, clamp: clampTo });
  }
  // ---- reduction ----
  const reduce = spec.reduce === undefined ? REDUCE : spec.reduce;
  if (reduce) {
    progress(0.86, 'Reducing the mesh');
    const opts = {
      Hp,
      fitTol: 0.01,
      bores: [...boreLocal.map((b) => ({ a: b.a, d: b.d, r: b.r })), ...accessLocal.map((b) => ({ a: b.a, d: b.d, r: b.r, half: true }))],
    };
    // to the tolerance; still over the limit, again with a wider one (exact parts never move)
    let tol = reduce.tol;
    idx = decimate(fp, idx, tag, { ...opts, tol });
    for (let pass = 0; pass < 3 && reduce.target > 0 && idx.length / 3 > reduce.target; pass++) {
      tol *= 2;
      idx = decimate(fp, idx, tag, { ...opts, tol, target: reduce.target });
    }
  }
  const c = compact(fp, idx, tag);
  fp = c.pos;
  idx = c.idx;
  tag = c.tag;
  // back to world coordinates (a rotation: orientation and volumes kept)
  const pos = new Float32Array(fp.length);
  for (let v = 0; v < tag.length; v++) {
    const p = fromFrame(fr, fp[v * 3], fp[v * 3 + 1], fp[v * 3 + 2]);
    pos[v * 3] = p[0];
    pos[v * 3 + 1] = p[1];
    pos[v * 3 + 2] = p[2];
  }
  progress(0.97, 'Checking');
  parts = pieces(pos, idx, tag.length);
  const kept = parts.filter((p) => Math.abs(p.volume) >= DEBRIS_MM3);
  progress(1, 'Done');
  return { pos, idx, tag, grid: { u0, v0, w0, h, nu, nv, nw, i0, j0 }, components: kept.length, debris: debris.length, volumes: kept.map((p) => p.volume), rawTriangles };
}

/**
 * The shell's patch of the model: the nodes inside its margin that stand no lower than the margin
 * nearest them – so on a tooth's steep side its border follows the height the margin has there
 * (a clean line round the teeth, not the node grid's staircase), and over a narrow gap between
 * teeth the shell bridges at that height.
 */
export function shellPatch(margin: MarginPoint[], Hp: Terrain, box: [number, number, number, number] = [0, 0, Hp.nu, Hp.nv]): { patch: Float32Array; level: Float32Array } {
  const { nu, h, H } = Hp;
  // the level along the margin: from point to point, each point's own (where it was set on the
  // model), then averaged over 1 mm either way
  const line: [number, number, number][] = [];
  const lv = margin.map(([u, v, w]) => (w === NONE || !Number.isFinite(w) ? terrainAt(Hp, u, v) : w));
  for (let i = 0; i < margin.length; i++) {
    const a = margin[i], b = margin[(i + 1) % margin.length];
    const la = lv[i], lb = lv[(i + 1) % margin.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25));
    for (let k = 0; k < n; k++) {
      const f = k / n;
      const l = la === NONE ? lb : lb === NONE ? la : la + (lb - la) * f;
      if (l !== NONE) line.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, l]);
    }
  }
  {
    const n = line.length, z = line.map((p) => p[2]);
    for (let i = 0; i < n; i++) {
      let a = 0;
      for (let k = -4; k <= 4; k++) a += z[(i + k + n) % n];
      line[i][2] = a / 9;
    }
  }
  const patch = new Float32Array(Hp.nu * Hp.nv);
  const levels = new Float32Array(Hp.nu * Hp.nv).fill(NONE);
  // (the margin's samples bucketed by 2 mm cells, for the nearest one)
  const B = 2, cells = new Map<string, number[]>();
  line.forEach((p, n) => {
    const k = `${Math.floor(p[0] / B)},${Math.floor(p[1] / B)}`;
    let l = cells.get(k);
    if (!l) cells.set(k, (l = []));
    l.push(n);
  });
  let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity;
  for (const [u, v] of margin) (ulo = Math.min(ulo, u)), (uhi = Math.max(uhi, u)), (vlo = Math.min(vlo, v)), (vhi = Math.max(vhi, v));
  const ia = Math.max(box[0], Math.floor((ulo - Hp.u0) / h)), ib = Math.min(box[2], Math.ceil((uhi - Hp.u0) / h), Hp.nu - 1);
  const ja = Math.max(box[1], Math.floor((vlo - Hp.v0) / h)), jb = Math.min(box[3], Math.ceil((vhi - Hp.v0) / h), Hp.nv - 1);
  for (let j = ja; j <= jb; j++)
    for (let i = ia; i <= ib; i++) {
      const o = i + j * nu;
      if (H[o] === NONE) continue;
      const u = Hp.u0 + i * h, v = Hp.v0 + j * h;
      if (polygonDistance(margin, u, v) >= 0) continue;
      let best = Infinity, level = NONE;
      const cu = Math.floor(u / B), cv = Math.floor(v / B);
      for (let r = 0; r < 40 && level === NONE; r++) {
        for (let dv = -r; dv <= r; dv++)
          for (let du = -r; du <= r; du++) {
            if (Math.max(Math.abs(du), Math.abs(dv)) !== r) continue;
            for (const n of cells.get(`${cu + du},${cv + dv}`) ?? []) {
              const d = (line[n][0] - u) ** 2 + (line[n][1] - v) ** 2;
              if (d < best) (best = d), (level = line[n][2]);
            }
          }
        // (one more ring: a nearer sample can sit in the next ring out)
        if (level !== NONE) {
          const r2 = r + 1;
          for (let dv = -r2; dv <= r2; dv++)
            for (let du = -r2; du <= r2; du++) {
              if (Math.max(Math.abs(du), Math.abs(dv)) !== r2) continue;
              for (const n of cells.get(`${cu + du},${cv + dv}`) ?? []) {
                const d = (line[n][0] - u) ** 2 + (line[n][1] - v) ** 2;
                if (d < best) (best = d), (level = line[n][2]);
              }
            }
        }
      }
      levels[o] = level;
      if (level !== NONE && H[o] >= level - 0.3) patch[o] = 1;
    }
  return { patch, level: levels };
}

/** Gaussian blur of a 3D grid (separable; σ in nodes), only where something is under `far`. */
function blur3(src: Float32Array, nx: number, ny: number, nz: number, sigma: number, far: number): Float32Array {
  const R = Math.max(1, Math.ceil(sigma * 2.5));
  const w: number[] = [];
  let sum = 0;
  for (let k = -R; k <= R; k++) sum += w[k + R] = Math.exp(-(k * k) / (2 * sigma * sigma));
  for (let k = 0; k < w.length; k++) w[k] /= sum;
  let a = src.slice();
  const strides = [1, nx, nx * ny], sizes = [nx, ny, nz];
  for (let ax = 0; ax < 3; ax++) {
    const b = a.slice();
    const st = strides[ax], n = sizes[ax];
    for (let o = 0; o < a.length; o++) {
      if (src[o] >= far) continue;
      const c = Math.floor(o / st) % n;
      let acc = 0, ws = 0;
      for (let k = -R; k <= R; k++) {
        const cc = c + k;
        if (cc < 0 || cc >= n) continue;
        acc += w[k + R] * a[o + k * st];
        ws += w[k + R];
      }
      b[o] = acc / ws;
    }
    a = b;
  }
  return a;
}

/** Push a point (frame) out of a bore (or a drill channel over a tube's top) radially. */
function pushOut(P: Float32Array, o: number, B: { a: Vec3; d: Vec3; r: number }, half: boolean) {
  const qx = P[o] - B.a[0], qy = P[o + 1] - B.a[1], qz = P[o + 2] - B.a[2];
  const ax = qx * B.d[0] + qy * B.d[1] + qz * B.d[2];
  if (half && ax < 0) return;
  const rx = qx - ax * B.d[0], ry = qy - ax * B.d[1], rz = qz - ax * B.d[2];
  const rr = Math.hypot(rx, ry, rz);
  if (rr >= B.r || rr < 1e-9) return;
  const f = B.r / rr;
  P[o] = B.a[0] + ax * B.d[0] + rx * f;
  P[o + 1] = B.a[1] + ax * B.d[1] + ry * f;
  P[o + 2] = B.a[2] + ax * B.d[2] + rz * f;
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
