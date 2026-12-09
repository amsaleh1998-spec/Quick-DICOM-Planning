// A made-up intraoral scan of the demo phantom's lower jaw (src/phantom.ts), in the phantom's
// coordinates: the gum over the alveolar ridge, with a scalloped gum line and papillae between the
// teeth; tooth-shaped crowns where the phantom has teeth (incisal edges, a canine tip, premolar and
// molar cusps around a central groove, widest a few mm above the gum and narrower towards it – the
// undercut a guide must not go below), gaps between the teeth; and the edentulous space of the
// missing lower left first molar, where the demo's implant goes. It is a surface open at its lower
// edge, as a real scan is, made as the boundary of a solid (an iso-surface), so it has no holes or
// overlaps. Plain arithmetic: runs in node (tests) and in the page.

import type { Vec3 } from './math';
import { PHANTOM_CREST, PHANTOM_TILT, PhantomTooth, phantomArch } from './phantom';
import { isoSurface } from './stl';
import { borderVertices, taubin } from './guide/engine/mesh';

/** Smooth maximum (rounds the corner where two surfaces meet, radius ≈ k). */
function smax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + (h * h * k) / 4;
}

const CREST = PHANTOM_CREST;

/** Height of a crown's occlusal surface above the crest at (ds along the arch, d across it), by tooth type. */
function occlusal(t: PhantomTooth, ds: number, d: number): number {
  const rw = t.w / 2;
  if (t.type <= 1) {
    // incisor: an incisal edge, mesio-distally straight, narrow bucco-lingually
    return 9.1 - 0.55 * d * d - 0.25 * Math.max(0, Math.abs(ds) / rw - 0.6) * 4;
  }
  if (t.type === 2) {
    // canine: a tip, slopes to both sides
    return 9.7 - 0.11 * ds * ds - 0.45 * d * d;
  }
  // premolars (one buccal and one lingual cusp) and molars (two or three of each), around a central groove
  const cusps: [number, number, number][] = [];
  const rows: [number, number][] = t.type <= 4 ? [[1.35, 1.6], [-1.25, 1.05]] : [[1.45, 1.45], [-1.4, 1.35]];
  const along = t.type <= 4 ? [0] : t.type === 5 ? [-0.5, 0, 0.5] : [-0.42, 0.42];
  for (const [cd, hgt] of rows) for (const a of along) cusps.push([a * rw, cd, hgt]);
  let bump = 0;
  for (const [cs, cd, hgt] of cusps) bump = Math.max(bump, hgt * Math.exp(-((ds - cs) ** 2 + (d - cd) ** 2) / 1.6));
  // marginal ridges at the mesial and distal ends of the occlusal table
  const ridge = 0.45 * Math.exp(-(((Math.abs(ds) - 0.72 * rw) / 0.7) ** 2));
  return 7.7 + Math.max(bump, ridge);
}

/** How wide a crown is at height zc above the crest (1 at its widest, 3 mm up): narrower towards the gum and towards the top. */
function bulge(zc: number): number {
  return zc >= 3 ? 1 - ((zc - 3) / 6.5) ** 2 * 0.35 : 1 - ((zc - 3) / 3) ** 2 * 0.18;
}

export interface DemoJaw {
  pos: Float32Array;
  idx: Uint32Array;
  /** the teeth (arch position, width, type) and where the missing first molar was: centre (world) and arch position */
  teeth: PhantomTooth[];
  gap: { s: number; w: number; center: Vec3; top: Vec3 };
  /** the arch at the crest (world points, every 1 mm), for tests */
  arch: Vec3[];
}

/**
 * Make the scan (h: grid step, mm – 0.4 gives about 290 000 triangles, as a real scan has). World =
 * the phantom's coordinates (voxel × 0.35 mm).
 */
export async function demoLowerJaw(h = 0.4): Promise<DemoJaw> {
  const A = phantomArch();
  const { arch, teeth, gap } = A;
  const zAt = (y: number, zEff: number) => zEff + PHANTOM_TILT * (y - 40);
  // the box round the arch
  let xlo = Infinity, xhi = -Infinity, ylo = Infinity, yhi = -Infinity;
  for (const p of arch) (xlo = Math.min(xlo, p.x)), (xhi = Math.max(xhi, p.x)), (ylo = Math.min(ylo, p.y)), (yhi = Math.max(yhi, p.y));
  const pad = 10;
  xlo -= pad;
  xhi += pad;
  ylo -= pad;
  yhi += pad;
  const zlo = zAt(ylo, CREST - 13), zhi = zAt(yhi, CREST + 11.5);
  const nx = Math.ceil((xhi - xlo) / h) + 1, ny = Math.ceil((yhi - ylo) / h) + 1, nz = Math.ceil((zhi - zlo) / h) + 1;
  // per (x, y): signed distance to the arch (+ buccal) and position along it, projected on its segments
  const D = new Float32Array(nx * ny), S = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = xlo + i * h, y = ylo + j * h;
      let best = Infinity, bs = 0, side = 1;
      for (let a = 0; a + 1 < arch.length; a++) {
        const p = arch[a], q = arch[a + 1];
        const ex = q.x - p.x, ey = q.y - p.y;
        const L2 = ex * ex + ey * ey;
        const t = Math.max(0, Math.min(1, ((x - p.x) * ex + (y - p.y) * ey) / L2));
        const dx = x - p.x - t * ex, dy = y - p.y - t * ey;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          bs = p.s + t * (q.s - p.s);
          // outside the parabola (in front of / around it) is buccal
          side = y > A.yFront + A.k * (x - A.x0) ** 2 ? -1 : 1;
        }
      }
      D[i + j * nx] = side * Math.sqrt(best);
      S[i + j * nx] = bs;
    }
  // per arch position: the teeth near it, and how high the gum rises there (papillae between two teeth)
  const sorted = [...teeth].sort((a, b) => a.s - b.s);
  const papilla = (s: number) => {
    let p = 0;
    for (let k = 0; k + 1 < sorted.length; k++) {
      const a = sorted[k], b = sorted[k + 1];
      if (b.s - b.w / 2 - (a.s + a.w / 2) > 1) continue; // (not neighbours: the gap)
      const mid = (a.s + a.w / 2 + b.s - b.w / 2) / 2;
      p = Math.max(p, Math.exp(-(((s - mid) / 1.6) ** 2)));
    }
    return p;
  };
  const field = new Float32Array(nx * ny * nz);
  const nxy = nx * ny;
  for (let j = 0; j < ny; j++) {
    const y = ylo + j * h;
    for (let i = 0; i < nx; i++) {
      const o2 = i + j * nx;
      const d = D[o2], s = S[o2];
      const nearTeeth = sorted.filter((t) => Math.abs(s - t.s) < t.w / 2 + 1.5);
      const gTop = 1.35 + 1.45 * papilla(s);
      for (let k = 0; k < nz; k++) {
        const z = zlo + k * h;
        const zc = z - PHANTOM_TILT * (y - 40) - CREST; // height above the crest
        let f: number;
        if (Math.abs(d) > 18 || s < 0.5 || s > A.archLen - 0.5) f = 5;
        else {
          // the gum over the ridge: wider downwards, rounded over the top
          const hw = 5.5 - Math.max(0, zc + CREST - 30) * 0.12 + 1.7;
          const top = gTop - 0.075 * d * d;
          f = smax(Math.abs(d) - hw, zc - top, 2);
          // the crowns
          for (const t of nearTeeth) {
            const ds = s - t.s;
            const bz = bulge(Math.max(-1, zc));
            const a = 0.95 * (t.w / 2) * bz, b = 0.95 * 4.2 * bz;
            const side = (Math.hypot(ds / a, d / b) - 1) * Math.min(a, b);
            let c = smax(side, zc - occlusal(t, ds, d), 0.7);
            c = Math.max(c, -1 - zc); // (down into the gum)
            if (c < f) f = c;
          }
        }
        field[o2 + k * nxy] = -f;
      }
    }
  }
  const m = await isoSurface({ nx, ny, nz, s: field, origin: [xlo, ylo, zlo], step: [h, h, h] });
  // open at its lower edge (as a scan): only what lies above 8 mm under the crest, and on the arch
  const P = m.pos;
  const keep = (v: number) => {
    const y = P[v * 3 + 1], z = P[v * 3 + 2];
    const zc = z - PHANTOM_TILT * (y - 40) - CREST;
    if (zc < -8) return false;
    const i = Math.round((P[v * 3] - xlo) / h), j = Math.round((y - ylo) / h);
    const s = S[Math.min(nx - 1, Math.max(0, i)) + Math.min(ny - 1, Math.max(0, j)) * nx];
    return s > 1.5 && s < A.archLen - 1.5;
  };
  const kv = new Uint8Array(P.length / 3);
  for (let v = 0; v < kv.length; v++) kv[v] = keep(v) ? 1 : 0;
  const tri: number[] = [];
  for (let t = 0; t < m.idx.length; t += 3) if (kv[m.idx[t]] && kv[m.idx[t + 1]] && kv[m.idx[t + 2]]) tri.push(m.idx[t], m.idx[t + 1], m.idx[t + 2]);
  // only the vertices still used
  const map = new Int32Array(kv.length).fill(-1);
  const pos: number[] = [];
  const idx = new Uint32Array(tri.length);
  for (let n = 0; n < tri.length; n++) {
    const v = tri[n];
    if (map[v] < 0) {
      map[v] = pos.length / 3;
      pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
    }
    idx[n] = map[v];
  }
  // smoothed a little (no grid steps), its open edge kept
  const P2 = Float32Array.from(pos);
  taubin(P2, idx, 4, { fixed: borderVertices(idx, P2.length / 3) });
  // the gap's centre at the crest and on the gum, and the arch (world)
  const archAt = (s: number): { x: number; y: number } => {
    for (let a = 0; a + 1 < arch.length; a++)
      if (arch[a + 1].s >= s) {
        const t = (s - arch[a].s) / (arch[a + 1].s - arch[a].s);
        return { x: arch[a].x + t * (arch[a + 1].x - arch[a].x), y: arch[a].y + t * (arch[a + 1].y - arch[a].y) };
      }
    return arch[arch.length - 1];
  };
  const g = archAt(gap.s);
  const out: Vec3[] = [];
  for (let s = 0; s <= A.archLen; s += 1) {
    const p = archAt(s);
    out.push([p.x, p.y, zAt(p.y, CREST)]);
  }
  return {
    pos: P2,
    idx,
    teeth,
    gap: { s: gap.s, w: gap.w, center: [g.x, g.y, zAt(g.y, CREST)], top: [g.x, g.y, zAt(g.y, CREST + 1.35)] },
    arch: out,
  };
}
