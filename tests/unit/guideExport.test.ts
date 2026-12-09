// Stage 8: the guide for printing. An offset (on the diameter) changes only its sleeve's seats, by
// exactly that offset; the exported STL is watertight, and measured back from the file its bores are
// true cylinders on the planned axes. The calibration piece: one seat per offset, each measuring the
// nominal Ø + its labelled offset, watertight.
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math';
import { BoreSpec, CylSpec, GuideSpec, buildGuide } from '../../src/guide/engine/field';
import { FrameNode, autoBars, padNode } from '../../src/guide/engine/frame';
import { checkEdges, offsetText, printReady, soupOf, withSeatOffsets } from '../../src/guide/engine/export';
import { SUGGESTED_RANGE, calibrationLayout, offsetRange } from '../../src/guide/engine/calibration';
import { fontText, textStrokes, textWidth } from '../../src/guide/engine/font';
import { stlBytes } from '../../src/stl';
import { readStl } from '../../src/meshio';
import { passiveOf } from './guideScene';
import { affDir, affPoint, angleDeg, fitCylinder, lineDistance, pointsOn } from './measure';

/** A made-up "DICOM" placement: mirrored in x and y (as LPS is to a RAS-like world), turned 20° and moved. */
const c = Math.cos(0.35), s = Math.sin(0.35);
const AFFINE = [-c, s, 0, 112.5, -s, -c, 0, -87.25, 0, 0, 1, 301.75];

function exportAndReadBack(pos: Float32Array, idx: Uint32Array) {
  const ready = printReady(pos, idx, AFFINE);
  const tris = soupOf(ready.pos, ready.idx);
  const bytes = stlBytes(tris, 'surgical guide (made up)', 'LPS');
  const back = readStl(bytes.buffer as ArrayBuffer);
  return { ready, back, bytes };
}

/** Each bore measured from the read-back file: Ø, distance of its axis from the plan's, angle. */
function measureBores(pos: Float32Array, bores: { a: Vec3; d: Vec3; r: number }[], t0: number, t1: number) {
  return bores.map((b) => {
    const a = affPoint(AFFINE, b.a), d = affDir(AFFINE, b.d);
    const pts = pointsOn(pos, a, d, b.r, t0, t1);
    const f = fitCylinder(pts, a, d, b.r);
    const top: Vec3 = [a[0] + d[0] * t1, a[1] + d[1] * t1, a[2] + d[2] * t1];
    return {
      n: pts.length,
      diameter: 2 * f.r,
      dErr: Math.abs(2 * f.r - 2 * b.r),
      posErr: Math.max(lineDistance(a, f.a, f.d), lineDistance(top, f.a, f.d)),
      angle: angleDeg(f.d, d),
      rms: f.rms,
    };
  });
}

describe('the stroke font', () => {
  it('draws what it knows, upper case, and measures it', () => {
    expect(fontText('Guided 5.0 × ø')).toBe('GUIDED 5.0 X Ø');
    expect(textStrokes('+0.05', 0, 0, 3).length).toBe(2 + 2 + 1 + 2 + 1);
    expect(textWidth('0', 6)).toBeCloseTo(4, 6);
    expect(offsetText(-0.1)).toBe('-0.10');
    expect(offsetText(0)).toBe('0.00');
    expect(offsetText(0.05)).toBe('+0.05');
  });
});

describe('print-ready meshes', () => {
  /** A closed box [x0, x1] × [0, 1] × [0, 1] with its own 8 vertices, faces outward. */
  const box = (x0: number, x1: number, y0 = 0, base = 0) => {
    const pos = [x0, y0, 0, x1, y0, 0, x1, y0 + 1, 0, x0, y0 + 1, 0, x0, y0, 1, x1, y0, 1, x1, y0 + 1, 1, x0, y0 + 1, 1];
    const f = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    return { pos, idx: f.map((i) => i + base) };
  };
  it('two solids touching along an edge come apart (not pinched); a float-width edge is collapsed', () => {
    // boxes sharing the edge x = 1, y = 1 (diagonal neighbours): a reader would join it into four triangles
    const A = box(0, 1), B = box(1, 2, 1, 8);
    const pos = Float32Array.from([...A.pos, ...B.pos]);
    const idx = Uint32Array.from([...A.idx, ...B.idx]);
    const naive = readStl(stlBytes(soupOf(pos, idx), 'x').buffer as ArrayBuffer);
    expect(checkEdges(naive.idx).nonManifold).toBeGreaterThan(0);
    const r = printReady(pos, idx);
    expect(r.check).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    const back = readStl(stlBytes(soupOf(r.pos, r.idx), 'x').buffer as ArrayBuffer);
    expect(checkEdges(back.idx)).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    // moved apart by 1 µm at most
    let moved = 0;
    for (let i = 0; i < r.pos.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < pos.length; j += 3) best = Math.min(best, Math.hypot(r.pos[i] - pos[j], r.pos[i + 1] - pos[j + 1], r.pos[i + 2] - pos[j + 2]));
      moved = Math.max(moved, best);
    }
    expect(moved).toBeLessThan(0.0011);
    // a box with a vertex a float's width from a corner, inside a face (fanned in): that sliver edge goes
    const C = box(0, 1);
    C.pos.push(1e-6, 1e-6, 0);
    C.idx.splice(0, 3, 0, 2, 8, 2, 1, 8, 1, 0, 8);
    const sl = printReady(Float32Array.from(C.pos), Uint32Array.from(C.idx));
    expect(sl.check).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    expect(sl.pos.length / 3).toBe(8);
    expect(sl.idx.length / 3).toBe(12);
  });
});

describe('guide export with sleeve offsets', () => {
  const h = 0.2;
  const { fr, Hp } = passiveOf(h);
  const t1 = (10 * Math.PI) / 180;
  const tubes: CylSpec[] = [
    { a: [8, 0, 3], d: [Math.sin(t1), 0, Math.cos(t1)], h: 5, r: 2.5 },
    { a: [-18, 0, 3], d: [0, 0, 1], h: 5, r: 3 },
  ];
  // a custom tube's bore (Ø 2.2) and a made-up library sleeve's seat (Ø 4.0)
  const bores: BoreSpec[] = [
    { a: tubes[0].a, d: tubes[0].d, r: 1.1, key: 'bore:2.2' },
    { a: tubes[1].a, d: tubes[1].d, r: 2.0, key: 'sleeve:Made-up / sleeve: S4' },
  ];
  const access: BoreSpec[] = tubes.map((t) => ({ a: [0, 1, 2].map((k) => t.a[k] + t.d[k] * t.h) as Vec3, d: t.d, r: t.r }));
  const contacts: Vec3[] = [
    [0, 0, 6.5],
    [-9, 2, 6.5],
  ];
  const nodes: FrameNode[] = [
    ...tubes.map((t, i) => ({ kind: 'tube' as const, index: i, p: [0, 1, 2].map((k) => t.a[k] + (t.d[k] * t.h) / 2) as Vec3 })),
    ...contacts.map((c, i) => ({ kind: 'pad' as const, index: i, p: padNode(c, fr, Hp, 1.5) })),
  ];
  const spec: GuideSpec = {
    kind: 'frame',
    h,
    margin: null,
    thickness: 0,
    pads: contacts.map((c) => ({ c: padNode(c, fr, Hp, 0), r: 2.5 })),
    areas: [],
    padThickness: 1.5,
    bars: autoBars(nodes, 1.2, fr, Hp).map((b) => ({ pts: b.pts, r: 1.2 })),
    tubes,
    bores,
    access,
    strokes: [],
  };

  it('an offset changes only that sleeve’s seats, by exactly the offset (on the diameter)', async () => {
    const off = 0.15;
    const nominal = await buildGuide(spec, fr, Hp);
    const wide = await buildGuide(withSeatOffsets(spec, { 'sleeve:Made-up / sleeve: S4': off }), fr, Hp);
    // the seat: every vertex on it now at the nominal radius + off / 2; the other bore as it was
    const radial = (pos: Float32Array, b: BoreSpec, tag: Uint8Array) => {
      const rs: number[] = [];
      for (let i = 0; i < tag.length; i++) {
        if (tag[i] !== 2) continue;
        const q = [pos[i * 3] - b.a[0], pos[i * 3 + 1] - b.a[1], pos[i * 3 + 2] - b.a[2]];
        const t = q[0] * b.d[0] + q[1] * b.d[1] + q[2] * b.d[2];
        const r = Math.hypot(q[0] - t * b.d[0], q[1] - t * b.d[1], q[2] - t * b.d[2]);
        if (Math.abs(r - b.r) < 0.3) rs.push(r);
      }
      return { n: rs.length, lo: Math.min(...rs), hi: Math.max(...rs) };
    };
    const seatN = radial(nominal.pos, bores[1], nominal.tag), seatW = radial(wide.pos, bores[1], wide.tag);
    expect(seatN.n).toBeGreaterThan(100);
    expect(seatW.n).toBeGreaterThan(100);
    expect(seatN.lo).toBeCloseTo(2.0, 4);
    expect(seatN.hi).toBeCloseTo(2.0, 4);
    expect(seatW.lo).toBeCloseTo(2.0 + off / 2, 4);
    expect(seatW.hi).toBeCloseTo(2.0 + off / 2, 4);
    const boreN = radial(nominal.pos, bores[0], nominal.tag), boreW = radial(wide.pos, bores[0], wide.tag);
    expect(boreW).toEqual(boreN);
    // everything away from the seat is the same, vertex for vertex (to float precision)
    const away = (pos: Float32Array) => {
      const out: Vec3[] = [];
      const b = bores[1];
      for (let i = 0; i < pos.length; i += 3) {
        const q = [pos[i] - b.a[0], pos[i + 1] - b.a[1], pos[i + 2] - b.a[2]];
        if (Math.hypot(q[0], q[1]) > 2.0 + off / 2 + 3 * h) out.push([pos[i], pos[i + 1], pos[i + 2]]);
      }
      return out;
    };
    const aN = away(nominal.pos), aW = away(wide.pos);
    expect(aW.length).toBe(aN.length);
    const cell = new Map<string, Vec3[]>();
    const ck = (p: Vec3) => p.map((x) => Math.round(x * 100)).join(',');
    for (const p of aW) cell.set(ck(p), [...(cell.get(ck(p)) ?? []), p]);
    let worst = 0;
    for (const p of aN) {
      let best = Infinity;
      const [i, j, k] = p.map((x) => Math.round(x * 100));
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) for (const q of cell.get(`${i + di},${j + dj},${k + dk}`) ?? []) best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
      worst = Math.max(worst, best);
    }
    expect(worst).toBeLessThan(1e-5);
    expect(() => withSeatOffsets(spec, { 'bore:2.2': 0.8 })).toThrow(/outside/);
  }, 120_000);

  it('exports watertight; measured back from the STL file, bores are true and on their axes', async () => {
    const offsets = { 'bore:2.2': 0.05, 'sleeve:Made-up / sleeve: S4': -0.05 };
    const g = await buildGuide(withSeatOffsets(spec, offsets), fr, Hp);
    const { ready, back, bytes } = exportAndReadBack(g.pos, g.idx);
    expect(ready.check).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    // the file, as another program reads it: welded by position, every edge between two triangles
    expect(checkEdges(back.idx)).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    expect(new TextDecoder().decode(bytes.slice(0, 80))).toMatch(/^SPACE=LPS /);
    const want = [
      { ...bores[0], r: 1.1 + 0.025 },
      { ...bores[1], r: 2.0 - 0.025 },
    ];
    const m = measureBores(back.pos, want, 0.3, 4.7);
    for (const b of m) {
      expect(b.n).toBeGreaterThan(100);
      expect(b.dErr).toBeLessThan(0.02);
      expect(b.posErr).toBeLessThan(0.02);
      expect(b.angle).toBeLessThan(0.1);
    }
    console.log(
      `guide STL: ${back.idx.length / 3} triangles, watertight; bores measured from the file: ` +
        m.map((b, i) => `Ø ${b.diameter.toFixed(4)} (planned ${(2 * want[i].r).toFixed(3)}, error ${b.dErr.toExponential(1)}), axis off by ≤ ${b.posErr.toExponential(1)} mm, ${b.angle.toExponential(1)}°, rms ${b.rms.toExponential(1)} (${b.n} points)`).join('; '),
    );
  }, 120_000);
});

describe('the calibration piece', () => {
  it('has a seat per offset, each nominal + its offset, watertight', async () => {
    const offsets = offsetRange(SUGGESTED_RANGE.from, SUGGESTED_RANGE.to, SUGGESTED_RANGE.step);
    expect(offsets).toEqual([-0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2]);
    const seat = { name: 'Made-up sleeve 5.0', seat: 5.8, outer: 8.2, height: 5 };
    const L = calibrationLayout(seat, offsets);
    expect(L.seats.map((x) => x.offset)).toEqual(offsets);
    const t0 = performance.now();
    const g = await buildGuide(L.spec, L.frame, L.Hp);
    const ms = performance.now() - t0;
    expect(g.components).toBe(1);
    const { ready, back } = exportAndReadBack(g.pos, g.idx);
    expect(ready.check).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    expect(checkEdges(back.idx)).toEqual({ open: 0, nonManifold: 0, misoriented: 0 });
    const m = measureBores(back.pos, L.seats, 0.3, seat.height - 0.3);
    m.forEach((b, i) => {
      expect(b.n).toBeGreaterThan(100);
      expect(Math.abs(b.diameter - (seat.seat + offsets[i]))).toBeLessThan(0.02);
      expect(b.posErr).toBeLessThan(0.02);
      expect(b.angle).toBeLessThan(0.1);
    });
    // the labels stand 0.45 mm proud of the plate
    let ridge = 0;
    for (let i = 0; i < g.pos.length; i += 3) {
      const inTube = L.seats.some((x) => Math.hypot(g.pos[i] - x.a[0], g.pos[i + 1] - x.a[1]) < seat.outer / 2 + 0.3);
      if (!inTube) ridge = Math.max(ridge, g.pos[i + 2]);
    }
    expect(ridge).toBeGreaterThan(L.size[2] + 0.3);
    expect(ridge).toBeLessThan(L.size[2] + 0.5);
    console.log(
      `calibration piece ${L.size.map((x) => x.toFixed(1)).join(' × ')} mm, ${back.idx.length / 3} triangles, ${Math.round(ms)} ms, watertight; seats measured from the file: ` +
        m.map((b, i) => `${offsetText(offsets[i])}: Ø ${b.diameter.toFixed(4)} (error ${Math.abs(b.diameter - seat.seat - offsets[i]).toExponential(1)})`).join(', ') +
        `; axis ≤ ${Math.max(...m.map((b) => b.posErr)).toExponential(1)} mm, ≤ ${Math.max(...m.map((b) => b.angle)).toExponential(1)}°`,
    );
  }, 120_000);
});
