// Finishing (stage 7) on a made-up scene: freeform additions, removals and smoothing, and a bar
// added by hand, on a frame guide. Whatever the edits, the guide stays one closed piece, never enters
// the passive model, keeps every bore and the drill's way in clear, and the tubes are not touched –
// even by an addition over a bore or a removal through a tube.
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math';
import { BoreSpec, CylSpec, GuideSpec, StrokeSpec, buildGuide } from '../../src/guide/engine/field';
import { FrameNode, autoBars, barOver, padNode } from '../../src/guide/engine/frame';
import { checkGuide, closedAndOriented, passiveOf } from './guideScene';

describe('finishing a frame guide', () => {
  const h = 0.2;
  const { fr, Hp } = passiveOf(h);
  const tubes: CylSpec[] = [
    { a: [8, 0, 3], d: [0, 0, 1], h: 5, r: 2.5 },
    { a: [-18, 0, 3], d: [0, 0, 1], h: 5, r: 3 },
  ];
  const bores: BoreSpec[] = [
    { a: tubes[0].a, d: tubes[0].d, r: 1.1 },
    { a: tubes[1].a, d: tubes[1].d, r: 2.0 },
  ];
  const access: BoreSpec[] = tubes.map((t) => ({ a: [t.a[0], t.a[1], t.a[2] + t.h] as Vec3, d: t.d, r: t.r }));
  const contacts: Vec3[] = [
    [0, 0, 6.5],
    [-9, 2, 6.5],
  ];
  const nodes: FrameNode[] = [
    ...tubes.map((t, i) => ({ kind: 'tube' as const, index: i, p: [t.a[0], t.a[1], t.a[2] + t.h / 2] as Vec3 })),
    ...contacts.map((c, i) => ({ kind: 'pad' as const, index: i, p: padNode(c, fr, Hp, 1.5) })),
  ];
  const auto = autoBars(nodes, 1.2, fr, Hp).map((b) => ({ pts: b.pts, r: 1.2 }));
  const spec = (strokes: StrokeSpec[], manual: [Vec3, Vec3][]): GuideSpec => ({
    kind: 'frame',
    h,
    margin: null,
    thickness: 2,
    pads: contacts.map((c) => ({ c: padNode(c, fr, Hp, 0), r: 2.5 })),
    areas: [],
    padThickness: 1.5,
    bars: [...auto, ...manual.map(([a, b]) => ({ pts: barOver(a, b, 1.2, fr, Hp), r: 1.2 }))],
    tubes,
    bores,
    access,
    strokes,
  });

  it('additions, removals, smoothing and a bar by hand: one piece, out of the passive model, bores clear', async () => {
    const strokes: StrokeSpec[] = [
      // material added along the bar between the teeth, and right over the first tube's bore
      { mode: 'add', pts: [[-3, 1, 7.5], [-6, 2, 7.6]], r: 1.5 },
      { mode: 'add', pts: [[8, 0, 8.5], [8, 0, 10]], r: 2 },
      // a removal straight through the second tube (it is protected) and a nick in a pad
      { mode: 'remove', pts: [[-18, -4, 5.5], [-18, 4, 5.5]], r: 1.5 },
      { mode: 'remove', pts: [[1.5, 1.5, 8]], r: 0.8 },
      // smoothing where a bar meets a pad
      { mode: 'smooth', pts: [[-1, 0, 7.5], [1, 0, 7.5]], r: 2 },
    ];
    // a bar by hand from the second tooth's pad down to the gum in front of it, and on to the first tube
    const manual: [Vec3, Vec3][] = [
      [[-9, 2, 8], [-9, -9, 1.5]],
      [[-9, -9, 1.5], [8, -2.5, 5.5]],
    ];
    const g = await buildGuide(spec(strokes, manual), fr, Hp);
    expect(closedAndOriented(g.idx)).toBe(true);
    expect(g.components).toBe(1);
    const c = checkGuide(g, fr, Hp, bores, access);
    expect(c.entered).toBe(0);
    expect(c.fit).toBeLessThan(0.05);
    for (const b of c.bores) {
      expect(b.n).toBeGreaterThan(50);
      expect(b.rErr).toBeLessThan(0.01);
      expect(b.inside).toBe(0);
    }
    expect(c.inAccess).toBe(0);
    // the second tube is whole where the removal ran through it: its wall at r = 3 all round at mid-height
    let wall = 0;
    for (let i = 0; i < g.tag.length; i++) {
      const x = g.pos[i * 3] + 18, y = g.pos[i * 3 + 1], z = g.pos[i * 3 + 2];
      if (Math.abs(z - 5.5) < 1 && Math.abs(Math.hypot(x, y) - 3) < 0.05 && Math.abs(y) > 2) wall++;
    }
    expect(wall).toBeGreaterThan(10);
    // the manual bar reaches the gum in front of the second tooth: material there
    let atGum = 0;
    for (let i = 0; i < g.tag.length; i++) if (Math.hypot(g.pos[i * 3] + 9, g.pos[i * 3 + 1] + 9) < 1) atGum++;
    expect(atGum).toBeGreaterThan(5);
    console.log(`finished guide: ${g.idx.length / 3} triangles; fit ${c.fit.toExponential(2)} mm; bore radius error ${c.bores.map((b) => b.rErr.toExponential(2)).join(', ')} mm`);
  }, 120_000);

  it('a removal that cuts the guide in two is reported as two pieces', async () => {
    // through the bar between the two teeth's pads, all the way down
    const zig: Vec3[] = [];
    for (let z = 2; z <= 13; z += 1.5) zig.push([-4.5, -8, z], [-4.5, 8, z]);
    const g = await buildGuide(spec([{ mode: 'remove', pts: zig, r: 1.5 }], []), fr, Hp);
    expect(g.components).toBeGreaterThan(1);
  }, 120_000);
});
