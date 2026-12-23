// Automatic alignment: the jaw and the place of a scan found by its teeth, without a starting position.
// The patient is made up: the library's crowns of both jaws over ridges of bone, painted into a CBCT
// (blurred, noisy); the scan is the same crowns in a ridge of gum, turned and moved like a scanner's file.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jawOrder, parseLibrary, unpackLibrary, type Jaw } from '../../src/waxup/library';
import { Affine, applyV, axisAngle, compose, fromRot, invert } from '../../src/affine';
import { ArchCurve } from '../../src/curve';
import { AutoAlignResult, JawSurface, autoAlign, crownPoints, isSure } from '../../src/autoAlign';
import { biteGrid, bitePlane, crownsInCbct, refineOnEdges } from '../../src/alignTargets';
import { KdTree, thinPoints } from '../../src/register';
import { isoSurface, smoothMesh } from '../../src/stl';
import { vertexNormals } from '../../src/meshio';
import { Volume } from '../../src/volume';
import type { Vec3 } from '../../src/math';

const lib = parseLibrary(await unpackLibrary(JSON.parse(readFileSync('public/library/teeth-bodyparts3d.json', 'utf8'))));
const UP: Vec3 = [0, 0, 1];
const SP = 0.4;
const DIMS: [number, number, number] = [200, 190, 130];
/** library coordinates -> the CBCT: the jaws a little apart (on a bite block), the upper front ahead */
const place: Record<Jaw, Affine> = { lower: [1, 0, 0, 40, 0, 1, 0, 18, 0, 0, 1, 24], upper: [1, 0, 0, 40, 0, 1, 0, 15.6, 0, 0, 1, 28] };
/** missing teeth (no arch is the same on both sides) */
const MISSING = [15, 26, 36, 47];

interface Mesh {
  pos: Float32Array;
  idx: Uint32Array;
}
const mapped = (M: Affine, p: ArrayLike<number>) => {
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) o.set(applyV(M, [p[i], p[i + 1], p[i + 2]]), i);
  return o;
};
const teethOf = (jaw: Jaw) => jawOrder(jaw).filter((f) => f % 10 !== 8 && !MISSING.includes(f));

/** Fill a closed mesh with a grey value (columns along z, inside between pairs of crossings). */
function paint(data: Float32Array, m: Mesh, value: number) {
  const [nx, ny, nz] = DIMS;
  const cols = new Map<number, number[]>();
  for (let t = 0; t < m.idx.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((q) => m.pos[m.idx[t + k] * 3 + q] / SP));
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(det) < 1e-9) continue;
    for (let j = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]))); j <= Math.min(ny - 1, Math.max(a[1], b[1], c[1])); j++)
      for (let i = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]))); i <= Math.min(nx - 1, Math.max(a[0], b[0], c[0])); i++) {
        // (a hair off the grid: no ray through an edge)
        const x = i + 1.3e-4, y = j + 2.7e-4;
        const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const k = i + nx * j;
        if (!cols.has(k)) cols.set(k, []);
        cols.get(k)!.push(a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
      }
  }
  for (const [k, z] of cols) {
    z.sort((p, q) => p - q);
    for (let s = 0; s + 1 < z.length; s += 2) for (let h = Math.max(0, Math.ceil(z[s])); h <= Math.min(nz - 1, z[s + 1]); h++) data[k + nx * ny * h] = value;
  }
}

function makeCbct(): Volume {
  const [nx, ny, nz] = DIMS;
  let d = new Float32Array(nx * ny * nz).fill(-900);
  for (const jaw of ['upper', 'lower'] as Jaw[]) {
    const up = jaw === 'lower' ? 1 : -1;
    const M = place[jaw];
    // soft tissue and bone along the arch, from 7 and 9 mm below the bite
    const c = new ArchCurve(lib.arch[jaw]);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const q = c.nearest(i * SP - M[3], j * SP - M[7]);
        if (q.dist > 14) continue;
        for (let k = 0; k < nz; k++) {
          const h = (k * SP - M[11]) * up;
          if (h > -7) continue;
          // gum and cheeks, then bone: a dense shell around a spongy inside
          d[i + nx * (j + ny * k)] = q.dist > 7 || h > -9 ? 50 : q.dist > 5.5 ? 1000 : 600 + 200 * Math.sin(i * 0.9) * Math.cos(k * 0.8 + j);
        }
      }
    for (const f of teethOf(jaw)) paint(d, { pos: mapped(M, lib.teeth.get(f)!.pos), idx: lib.teeth.get(f)!.idx }, f === 46 ? 3000 : 2100);
  }
  // blur (a scanner's), along each axis
  for (const st of [1, nx, nx * ny]) {
    const o = d.slice();
    for (let i = 2 * st; i < d.length - 2 * st; i++) o[i] = 0.06 * (d[i - 2 * st] + d[i + 2 * st]) + 0.24 * (d[i - st] + d[i + st]) + 0.4 * d[i];
    d = o;
  }
  let s = 1;
  const noise = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * 160;
  return new Volume(DIMS, [SP, SP, SP], Int16Array.from(d, (v) => v + noise()), {} as never);
}

/** The scan of some teeth of a jaw (CBCT coordinates): their crowns in a half tube of gum. `solid`: crowns closed all round. */
function scanOf(jaw: Jaw, teeth: number[], solid = false): Mesh {
  const up = jaw === 'lower' ? 1 : -1;
  const c = new ArchCurve(lib.arch[jaw]);
  const at = teeth.map((f) => c.nearest(lib.teeth.get(f)!.centroid[0], lib.teeth.get(f)!.centroid[1]).s);
  const s0 = Math.min(...at) - 7, s1 = Math.max(...at) + 7;
  const pos: number[] = [], idx: number[] = [];
  const n = 160, m = 24;
  for (let i = 0; i <= n; i++) {
    const p = c.at(s0 + ((s1 - s0) * i) / n);
    for (let k = 0; k <= m; k++) {
      const a = (Math.PI * k) / m, r = Math.cos(a) * 7;
      pos.push(p.p[0] + p.n[0] * r, p.p[1] + p.n[1] * r, up * (-11 + 4 * Math.sin(a)));
    }
  }
  for (let i = 0; i < n; i++)
    for (let k = 0; k < m; k++) {
      const a = i * (m + 1) + k, b = a + m + 1;
      idx.push(...(up > 0 ? [a, a + 1, b, b, a + 1, b + 1] : [a, b, a + 1, b, b + 1, a + 1]));
    }
  for (const f of teeth) {
    const t = lib.teeth.get(f)!, o = pos.length / 3;
    for (const v of t.pos) pos.push(v);
    // (a scanner sees a crown's outside, not its underside in the gum)
    for (let i = 0; i < t.idx.length; i += 3) {
      const v = [t.idx[i], t.idx[i + 1], t.idx[i + 2]];
      if (solid || v.some((q) => t.pos[q * 3 + 2] * up > -7.5)) idx.push(o + v[0], o + v[1], o + v[2]);
    }
  }
  return { pos: mapped(place[jaw], pos), idx: Uint32Array.from(idx) };
}

/** the scanner's coordinates */
const SCANNER = fromRot(axisAngle([0.6, -0.48, 0.64], 2.1), [70, -20, 115]);

const vol = makeCbct();
const bite = bitePlane(vol, UP);
/** the surface around the bite: no segmentation at all */
const jaws: JawSurface[] = await (async () => {
  const m = await isoSurface(biteGrid(vol, UP, bite, vol.boneThreshold(), 0.4));
  await smoothMesh(m, 10, 0.5, -0.53);
  const t = thinPoints(m.pos, vertexNormals(m.pos, m.idx), 0.5);
  return (['upper', 'lower'] as Jaw[]).map((jaw) => ({ jaw, ...t, crowns: crownsInCbct(vol, t, jaw, UP, bite, 0.5) }));
})();

function align(jaw: Jaw, teeth: number[], { solid = false, ...more }: { thorough?: boolean; starts?: Affine[]; solid?: boolean } = {}): { r: AutoAlignResult; off: number; T: Affine } {
  const s = scanOf(jaw, teeth, solid);
  const pos = mapped(SCANNER, s.pos);
  const r = autoAlign({ pos, nrm: vertexNormals(pos, s.idx), jaws, up: UP, ...more });
  const T = refineOnEdges(vol, r.crowns, r.fits[0].T).T;
  // where the crowns end up, against where they are
  const back = compose(T, SCANNER);
  let off = 0;
  for (const f of teeth) {
    const p = applyV(place[jaw], lib.teeth.get(f)!.centroid), q = applyV(back, p);
    off = Math.max(off, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
  }
  return { r, off, T };
}

describe('automatic alignment', () => {
  it('finds where the crowns are in a CBCT without segments', () => {
    expect(Math.abs(bite - 26)).toBeLessThan(8);
    for (const j of jaws) {
      const tips = mapped(place[j.jaw], teethOf(j.jaw).flatMap((f) => [...lib.teeth.get(f)!.pos]));
      const tree = new KdTree(tips);
      const c = j.crowns!.pts;
      let on = 0;
      for (let i = 0; i < c.length; i += 3) if (tree.nearest(c[i], c[i + 1], c[i + 2], 1) >= 0) on++;
      expect(on, j.jaw).toBeGreaterThan(1000);
    }
  });

  it.each(['lower', 'upper'] as Jaw[])('puts a %s jaw scan in its place', (jaw) => {
    const { r, off } = align(jaw, teethOf(jaw));
    expect(r.fits[0].jaw).toBe(jaw);
    expect(isSure(r.fits)).toBe(true);
    expect(off).toBeLessThan(0.15);
  }, 60_000);

  it('finds the side the teeth are on in a solid model, which faces all ways', () => {
    const { r, off } = align('upper', teethOf('upper'), { solid: true, thorough: false });
    expect(r.fits[0].jaw).toBe('upper');
    expect(isSure(r.fits)).toBe(true);
    expect(off).toBeLessThan(0.15);
  }, 60_000);

  it('puts a section (the lower front teeth and premolars) in its place', () => {
    const { r, off } = align('lower', [45, 44, 43, 42, 41, 31, 32, 33]);
    expect(r.fits[0].jaw).toBe('lower');
    expect(isSure(r.fits)).toBe(true);
    expect(off).toBeLessThan(0.25);
  }, 60_000);

  it('is not sure of a wrong place: a scan of teeth that are not in the CBCT', () => {
    // two molars, one of which this patient has lost
    const { r, off } = align('upper', [26, 27], { thorough: false });
    expect(isSure(r.fits) && off > 1).toBe(false);
  }, 60_000);

  it('takes the position of an aligned scan of the same session, but not for the other jaw', () => {
    // (the upper scan's position turns up as the lower jaw's best place only if its teeth point down)
    const { r, off } = align('lower', teethOf('lower'), { thorough: false, starts: [invert(SCANNER)] });
    expect(r.fits[0].jaw).toBe('lower');
    expect(isSure(r.fits)).toBe(true);
    expect(off).toBeLessThan(0.15);
  }, 60_000);

  it('finds the edges of the enamel from up to half a millimetre away', () => {
    const s = scanOf('lower', teethOf('lower'));
    const c = crownPoints(s.pos, vertexNormals(s.pos, s.idx), UP);
    const start = fromRot(axisAngle([0, 0.6, 0.8], 0.006), [0.25, -0.2, 0.3]);
    const e = refineOnEdges(vol, c, start);
    for (const p of [[20, 44, 24], [60, 44, 24], [40, 18, 24]] as Vec3[]) {
      const q = applyV(e.T, p);
      expect(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])).toBeLessThan(0.12);
    }
    expect(e.rms).toBeLessThan(0.2);
  });

  it('sees no crowns on a flat ridge or palate', () => {
    const pos: number[] = [], nrm: number[] = [];
    for (let x = 0; x < 60; x += 0.5) for (let y = 0; y < 50; y += 0.5) pos.push(x, y, 1.5 * Math.sin((Math.PI * x) / 60)), nrm.push(0, 0, 1);
    expect(crownPoints(Float32Array.from(pos), Float32Array.from(nrm), UP).pos.length).toBeLessThan(300);
  });
});
