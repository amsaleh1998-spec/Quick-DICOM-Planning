// The shell guide (stage 6) on a made-up scene: a margin suggested around two tubes, a 2 mm shell
// over the passive model inside it with the tubes merged in. One closed piece; never inside the
// passive model; the fitting surface on it; bores true and clear; the drill's way in clear.
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math';
import { NONE, terrainAt, toFrame } from '../../src/guide/engine/terrain';
import { BoreSpec, CylSpec, buildGuide, polygonDistance } from '../../src/guide/engine/field';
import { convexHull, marginAround, tubeSupports } from '../../src/guide/engine/shell';
import { checkGuide, closedAndOriented, passiveOf } from './guideScene';

describe('the margin around the tubes', () => {
  it('a convex hull, widened: every point well inside it', () => {
    const pts: [number, number][] = [
      [0, 0],
      [10, 0],
      [5, 3],
      [10, 6],
      [0, 6],
      [4, 1],
    ];
    expect(convexHull(pts).length).toBe(4);
    const m = marginAround(pts, 5);
    expect(m.length).toBe(48);
    for (const p of pts) expect(polygonDistance(m, p[0], p[1])).toBeLessThan(-4.9);
    // and not much more than that: a hull corner is about 5 mm from the margin
    expect(polygonDistance(m, 10, 6)).toBeGreaterThan(-5.01);
    // one point: a circle
    const c = marginAround([[3, 4]], 2, 32);
    for (const q of c) expect(Math.hypot(q[0] - 3, q[1] - 4)).toBeCloseTo(2, 9);
  });
});

describe('a shell guide', () => {
  const h = 0.2;
  const { fr, Hp } = passiveOf(h);
  const t1 = (8 * Math.PI) / 180;
  const tubes: CylSpec[] = [
    // (both well above the shell's top: carried down to it by their supports)
    { a: [12, -1, 5], d: [Math.sin(t1), 0, Math.cos(t1)], h: 5, r: 2.5 },
    { a: [-20, -6, 5], d: [0, 0, 1], h: 4, r: 3 },
  ];
  const bores: BoreSpec[] = [
    { a: tubes[0].a, d: tubes[0].d, r: 1.1 },
    { a: tubes[1].a, d: tubes[1].d, r: 2.0 },
  ];
  const access: BoreSpec[] = tubes.map((t) => ({ a: [0, 1, 2].map((k) => t.a[k] + t.d[k] * t.h) as Vec3, d: t.d, r: t.r }));
  const margin = marginAround(
    tubes.map((t) => toFrame(fr, t.a).slice(0, 2) as [number, number]),
    7,
  );

  it('covers the model inside the margin with the tubes merged in: one piece, fitting, bores clear', async () => {
    const t0 = performance.now();
    const supports = tubeSupports(tubes, fr, Hp);
    expect(supports.length).toBe(2);
    // without them, the tubes float over the shell
    const bare = await buildGuide({ kind: 'shell', h, margin, thickness: 2, pads: [], areas: [], padThickness: 1, bars: [], tubes, bores, access, strokes: [] }, fr, Hp);
    expect(bare.components).toBe(3);
    const g = await buildGuide({ kind: 'shell', h, margin, thickness: 2, pads: [], areas: [], padThickness: 1, bars: supports, tubes, bores, access, strokes: [] }, fr, Hp);
    const ms = performance.now() - t0;
    expect(closedAndOriented(g.idx)).toBe(true);
    expect(g.components).toBe(1);
    const c = checkGuide(g, fr, Hp, bores, access);
    expect(c.entered).toBe(0);
    expect(c.fitting).toBeGreaterThan(2000);
    expect(c.fit).toBeLessThan(0.05);
    for (const b of c.bores) {
      expect(b.n).toBeGreaterThan(50);
      expect(b.rErr).toBeLessThan(0.01);
      expect(b.inside).toBe(0);
    }
    expect(c.inAccess).toBe(0);
    // 2 mm thick: over the gum well inside the margin, its top 2 mm over the passive model
    let top = -Infinity;
    const q0 = toFrame(fr, [-5, -6.5, 0]); // (over open gum, 8 mm from the teeth)
    for (let i = 0; i < g.tag.length; i++) {
      const q = toFrame(fr, g.pos, i * 3);
      if (Math.hypot(q[0] - q0[0], q[1] - q0[1]) < 0.3) top = Math.max(top, q[2]);
    }
    const T = terrainAt(Hp, q0[0], q0[1]);
    expect(T).not.toBe(NONE);
    expect(top - T).toBeGreaterThan(2 - 0.2);
    expect(top - T).toBeLessThan(2 + 0.2);
    console.log(`shell guide: ${g.idx.length / 3} triangles, ${Math.round(ms)} ms; fit ${c.fit.toExponential(2)} mm; bore radius error ${c.bores.map((b) => b.rErr.toExponential(2)).join(', ')} mm; thickness ${(top - T).toFixed(3)} mm`);
  }, 90_000);
});
