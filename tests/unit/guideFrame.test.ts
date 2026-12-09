// The frame guide (stage 5) on a made-up scene: pads on two teeth and a soft-tissue area, two tubes,
// bars from a minimum spanning tree lifted over the passive model. One closed piece; never inside
// the passive model; the fitting surface on it; bores true and clear; the drill's way in clear.
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math';
import { NONE, terrainAt, toFrame } from '../../src/guide/engine/terrain';
import { BoreSpec, CylSpec, buildGuide } from '../../src/guide/engine/field';
import { FrameNode, areaNode, autoBars, barOver, padNode, spanningTree } from '../../src/guide/engine/frame';
import { checkGuide, closedAndOriented, passiveOf } from './guideScene';

describe('spanning tree', () => {
  it('joins every node with the least total length', () => {
    const pts: Vec3[] = [
      [0, 0, 0],
      [10, 0, 0],
      [0, 1, 0],
      [10, 2, 0],
      [5, 0, 0],
    ];
    const e = spanningTree(pts);
    expect(e.length).toBe(4);
    const len = e.reduce((s, [i, j]) => s + Math.hypot(...([0, 1, 2].map((k) => pts[i][k] - pts[j][k]) as [number, number, number])), 0);
    expect(len).toBeCloseTo(1 + 5 + 5 + 2, 6);
    // connected
    const seen = new Set([0]);
    for (let pass = 0; pass < 5; pass++) for (const [i, j] of e) if (seen.has(i) || seen.has(j)) (seen.add(i), seen.add(j));
    expect(seen.size).toBe(5);
    expect(spanningTree([[0, 0, 0]])).toEqual([]);
  });
});

describe('a bar over the passive model', () => {
  const { fr, Hp } = passiveOf(0.2);
  it('rests on the model where it would run through it, keeps its ends', () => {
    // straight across the first tooth, 1 mm over the gum: it must go over the tooth's top
    const a: Vec3 = [-6, -8, 1.5], b: Vec3 = [6, 8, 1.5];
    const r = 1.2;
    const pts = barOver(a, b, r, fr, Hp);
    const dist = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    expect(dist(pts[0], a)).toBeLessThan(1e-9);
    expect(dist(pts[pts.length - 1], b)).toBeLessThan(1e-9);
    let lowest = Infinity, top = -Infinity;
    for (const p of pts.slice(1, -1)) {
      const q = toFrame(fr, p);
      const T = terrainAt(Hp, q[0], q[1]);
      if (T !== NONE) lowest = Math.min(lowest, q[2] - T);
      top = Math.max(top, p[2]);
    }
    expect(lowest).toBeGreaterThanOrEqual(r - 1e-6); // its centre at least its radius over the model
    expect(top).toBeGreaterThan(6.6 + r - 0.05); // over the tooth's top (6.5 + offset)
  });
});

describe('a frame guide', () => {
  const h = 0.2;
  const { fr, Hp } = passiveOf(h);
  // two tubes beside the teeth (one tilted 10°), bore Ø 2.2 (a drill) and Ø 4.0 (a sleeve's seat)
  const t1 = (10 * Math.PI) / 180;
  const tubes: CylSpec[] = [
    { a: [8, 0, 3], d: [Math.sin(t1), 0, Math.cos(t1)], h: 5, r: 2.5 },
    { a: [-18, 0, 3], d: [0, 0, 1], h: 5, r: 3 },
  ];
  const bores: BoreSpec[] = [
    { a: tubes[0].a, d: tubes[0].d, r: 1.1 },
    { a: tubes[1].a, d: tubes[1].d, r: 2.0 },
  ];
  const access: BoreSpec[] = tubes.map((t) => ({ a: [0, 1, 2].map((k) => t.a[k] + t.d[k] * t.h) as Vec3, d: t.d, r: t.r }));
  const contacts: Vec3[] = [
    [0, 0, 6.5],
    [-9, 2, 6.5],
  ];
  const area: [number, number][] = [
    [-4, 8],
    [4, 8],
    [4, 12],
    [-4, 12],
  ].map(([x, y]) => toFrame(fr, [x, y, 0]).slice(0, 2) as [number, number]);
  const padThickness = 1.5, padR = 2.5, barR = 1.2;

  it('is one closed piece over the passive model, its bores and the drill’s way in clear', async () => {
    const nodes: FrameNode[] = [
      ...tubes.map((t, i) => ({ kind: 'tube' as const, index: i, p: [0, 1, 2].map((k) => t.a[k] + (t.d[k] * t.h) / 2) as Vec3 })),
      ...contacts.map((c, i) => ({ kind: 'pad' as const, index: i, p: padNode(c, fr, Hp, padThickness) })),
      { kind: 'area', index: 0, p: areaNode(area, fr, Hp, padThickness)! },
    ];
    const bars = autoBars(nodes, barR, fr, Hp);
    expect(bars.length).toBe(nodes.length - 1);
    const t0 = performance.now();
    const g = await buildGuide(
      {
        kind: 'frame',
        h,
        margin: null,
        thickness: 0,
        pads: contacts.map((c) => ({ c: padNode(c, fr, Hp, 0), r: padR })),
        areas: [area],
        padThickness,
        bars: bars.map((b) => ({ pts: b.pts, r: barR })),
        tubes,
        bores,
        access,
        strokes: [],
      },
      fr,
      Hp,
    );
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(30_000);
    expect(closedAndOriented(g.idx)).toBe(true);
    expect(g.components).toBe(1);
    const c = checkGuide(g, fr, Hp, bores, access);
    expect(c.entered).toBe(0);
    expect(c.fitting).toBeGreaterThan(300);
    expect(c.fit).toBeLessThan(0.05);
    for (const b of c.bores) {
      expect(b.n).toBeGreaterThan(50);
      expect(b.rErr).toBeLessThan(0.01);
      expect(b.inside).toBe(0);
    }
    expect(c.inAccess).toBe(0);
    console.log(`frame guide: ${g.idx.length / 3} triangles, ${Math.round(ms)} ms; fit ${c.fit.toExponential(2)} mm; bore radius error ${c.bores.map((b) => b.rErr.toExponential(2)).join(', ')} mm`);
  }, 90_000);
});
