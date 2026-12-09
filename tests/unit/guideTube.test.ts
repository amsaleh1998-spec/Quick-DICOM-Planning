// Guide tubes: the exact tube mesh (closed, outward, the planned size) and the collision geometry.
import { describe, expect, it } from 'vitest';
import { hollowCylinder } from '../../src/guide/tubeMesh';
import { Cyl, cylindersOverlap, inCylinder, segmentDistance, tubeCollisions } from '../../src/guide/collisions';
import { createImplant, implantParts, platformOf, tubeEnds } from '../../src/implant';
import type { Vec3 } from '../../src/math';

/** Every edge shared by exactly two triangles, in opposite directions. */
function closedAndOriented(idx: Uint32Array): boolean {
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
function volume(pos: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6;
  }
  return v;
}

describe('tube mesh', () => {
  it('is closed, faces outward and has the planned size, along any axis', () => {
    const up: Vec3 = [0.3, -0.2, 0.93];
    const n = Math.hypot(...up);
    const m = hollowCylinder([5, 6, 7], up.map((v) => v / n) as Vec3, 5, 1.1, 2.5, 128);
    expect(closedAndOriented(m.idx)).toBe(true);
    // a 128-gon ring's area: (n/2) sin(2π/n) r²
    const ring = (r: number) => 64 * Math.sin((2 * Math.PI) / 128) * r * r;
    expect(volume(m.pos, m.idx)).toBeCloseTo(5 * (ring(2.5) - ring(1.1)), 4);
    expect(volume(m.pos, m.idx)).toBeGreaterThan(0);
    // every bore vertex at exactly the bore radius from the axis
    const a: Vec3 = [5, 6, 7], d = up.map((v) => v / n);
    for (let i = 0; i < m.pos.length; i += 3) {
      const q = [m.pos[i] - a[0], m.pos[i + 1] - a[1], m.pos[i + 2] - a[2]];
      const t = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
      const r = Math.hypot(q[0] - t * d[0], q[1] - t * d[1], q[2] - t * d[2]);
      expect(Math.min(Math.abs(r - 1.1), Math.abs(r - 2.5))).toBeLessThan(1e-5);
    }
  });
  it('a solid cylinder too', () => {
    const m = hollowCylinder([0, 0, 0], [0, 0, 1], 3, 0, 1, 64);
    expect(closedAndOriented(m.idx)).toBe(true);
    expect(volume(m.pos, m.idx)).toBeGreaterThan(0);
  });
});

describe('tube placement', () => {
  it('sits on the implant axis, its bottom `offset` above the platform', () => {
    const imp = createImplant([10, 20, 30], [0, 0, -1], 4, 10); // axis to the apex: down
    imp.tube = { inner: 2.2, outer: 5, height: 5, offset: 4 };
    const e = tubeEnds(imp)!;
    const p = platformOf(imp);
    expect(e.bottom).toEqual([p[0], p[1], p[2] + 4]);
    expect(e.top[2] - e.bottom[2]).toBeCloseTo(5, 9);
    const part = implantParts(imp, null).find((c) => c.kind === 'tube')!;
    expect(part.rIn).toBeCloseTo(1.1);
    expect(part.radius).toBeCloseTo(2.5);
    imp.tubeHidden = true;
    expect(implantParts(imp, null).some((c) => c.kind === 'tube')).toBe(false);
  });
});

describe('collision geometry', () => {
  const c = (a: Vec3, d: Vec3, h: number, r: number): Cyl => ({ a, d, h, r });
  it('points inside a cylinder', () => {
    const k = c([0, 0, 0], [0, 0, 1], 5, 2);
    expect(inCylinder(k, 1, 1, 2)).toBe(true);
    expect(inCylinder(k, 2, 1, 2)).toBe(false);
    expect(inCylinder(k, 0, 0, 5.5)).toBe(false);
  });
  it('segment distances', () => {
    expect(segmentDistance([0, 0, 0], [0, 0, 5], [3, 0, 0], [3, 0, 5])).toBeCloseTo(3, 9);
    expect(segmentDistance([0, 0, 0], [0, 0, 5], [-1, 2, 7], [1, 2, 7])).toBeCloseTo(Math.hypot(2, 2), 9);
  });
  it('two parallel tubes overlap exactly when their walls meet', () => {
    const a = c([0, 0, 0], [0, 0, 1], 5, 2.5);
    expect(cylindersOverlap(a, c([4.9, 0, 0], [0, 0, 1], 5, 2.5))).toBe(true);
    expect(cylindersOverlap(a, c([5.2, 0, 0], [0, 0, 1], 5, 2.5))).toBe(false);
    // tilted towards each other at the top
    expect(cylindersOverlap(a, c([6, 0, 0], [-0.4, 0, 0.92], 6, 2.5))).toBe(true);
    // one above the other
    expect(cylindersOverlap(a, c([0, 0, 5.2], [0, 0, 1], 5, 2.5))).toBe(false);
  });
});

describe('what a tube runs into', () => {
  // a minimal stand-in for the app: implants, scans, wax-up teeth and a label grid
  const fakeApp = (opts: { implants: ReturnType<typeof createImplant>[]; scanPts?: number[]; toothPts?: number[]; toothFdi?: number; labelAt?: (x: number, y: number, z: number) => number }) =>
    ({
      implants: opts.implants,
      scans: opts.scanPts
        ? [{ id: 1, name: 'lower jaw', kind: 'lower', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], mesh: { pos: Float32Array.from(opts.scanPts), idx: new Uint32Array([0, 1, 2]), col: null } }]
        : [],
      wax: { shown: () => (opts.toothPts ? [{ fdi: opts.toothFdi ?? 45, jaw: 'lower', pos: Float32Array.from(opts.toothPts), idx: new Uint32Array([0, 1, 2]), T: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], geo: 0 }] : []) },
      seg: {
        segments: opts.labelAt ? [{ id: 7, name: 'Lower teeth', voxels: 100, ai: { cls: 4 } }] : [],
        labels: opts.labelAt ? new Uint8Array(1) : null,
        gs: [0.4, 0.4, 0.4],
        labelAt: opts.labelAt ?? (() => 0),
      },
    }) as unknown as Parameters<typeof tubeCollisions>[0];
  const withTube = (x: number, name: string) => {
    const imp = createImplant([x, 0, -5], [0, 0, -1], 4, 10); // platform at z = 0
    imp.name = name;
    imp.tube = { inner: 2.2, outer: 5, height: 5, offset: 4 }; // tube: z 4 … 9
    return imp;
  };
  it('another tube', () => {
    const a = withTube(0, '36'), b = withTube(4, '37');
    expect(tubeCollisions(fakeApp({ implants: [a, b] }), a).map((c) => c.kind)).toEqual(['tube']);
    b.center = [6, 0, -5];
    expect(tubeCollisions(fakeApp({ implants: [a, b] }), a)).toEqual([]);
  });
  it('the scan it would sit on', () => {
    const a = withTube(0, '36');
    expect(tubeCollisions(fakeApp({ implants: [a], scanPts: [0.5, 0, 5, 9, 9, 9, 8, 9, 9] }), a).map((c) => c.kind)).toEqual(['scan']);
    expect(tubeCollisions(fakeApp({ implants: [a], scanPts: [0.5, 0, 3.5, 9, 9, 9, 8, 9, 9] }), a)).toEqual([]); // below the tube
  });
  it('a neighbouring tooth: a wax-up tooth other than its own, or a teeth segment', () => {
    const a = withTube(0, '36');
    const pts = [2, 0, 6, 9, 9, 9, 8, 9, 9];
    expect(tubeCollisions(fakeApp({ implants: [a], toothPts: pts, toothFdi: 37 }), a).map((c) => c.with)).toEqual(['tooth 37 (wax-up)']);
    expect(tubeCollisions(fakeApp({ implants: [a], toothPts: pts, toothFdi: 36 }), a)).toEqual([]); // its own crown
    const seg = fakeApp({ implants: [a], labelAt: (x, _y, z) => (x > 1.8 && z > 6 ? 7 : 0) });
    expect(tubeCollisions(seg, a).map((c) => c.with)).toEqual(['a tooth (Lower teeth)']);
  });
});
