// Anchor pins: where their tube is measured from (where they enter the bone) and what they are
// flagged for – a nerve, a tooth root, an implant.
import { describe, expect, it } from 'vitest';
import { createImplant, pinEntry, tubeEnds } from '../../src/implant';
import { pinWarnings } from '../../src/guide/pins';

function pin(x: number) {
  // 15 mm long, axis down, entering the bone at z = 0, 8 mm deep: its tip at z = -8
  const p = createImplant([x, 0, -8 + 7.5], [0, 0, -1], 1.5, 15);
  p.pin = { depth: 8, lib: null };
  p.name = 'Pin 1';
  return p;
}

describe('anchor pins', () => {
  it('enter the bone `depth` above their tip; their tube is measured from there', () => {
    const p = pin(0);
    expect(pinEntry(p)).toEqual([0, 0, 0]);
    p.tube = { inner: 1.6, outer: 4.5, height: 5, offset: 3 };
    const e = tubeEnds(p)!;
    expect(e.bottom).toEqual([0, 0, 3]);
    expect(e.top).toEqual([0, 0, 8]);
  });

  const fakeApp = (o: { implants: ReturnType<typeof createImplant>[]; nerveD?: number; labelAt?: (x: number, y: number, z: number) => number }) =>
    ({
      implants: o.implants,
      nerveDistances: () => (o.nerveD === undefined ? [] : [{ nerve: { name: 'Right IAN' }, d: o.nerveD }]),
      seg: {
        segments: o.labelAt ? [{ id: 3, name: 'Lower teeth', voxels: 10, ai: { cls: 4 } }] : [],
        labels: o.labelAt ? new Uint8Array(1) : null,
        gs: [0.3, 0.3, 0.3],
        labelAt: o.labelAt ?? (() => 0),
      },
    }) as unknown as Parameters<typeof pinWarnings>[0];

  it('flagged near a nerve (< 2 mm), an implant (< 1 mm) or a tooth root (within 1 mm)', () => {
    const p = pin(0);
    expect(pinWarnings(fakeApp({ implants: [p], nerveD: 3 }), p)).toEqual([]);
    expect(pinWarnings(fakeApp({ implants: [p], nerveD: 1.2 }), p).map((w) => w.kind)).toEqual(['nerve']);
    // an implant (Ø 4) whose wall is 0.5 mm from the pin's
    const imp = createImplant([0.75 + 0.5 + 2, 0, -5], [0, 0, -1], 4, 10);
    imp.name = '36';
    const w = pinWarnings(fakeApp({ implants: [p, imp] }), p);
    expect(w.map((x) => [x.kind, x.with])).toEqual([['implant', 'implant 36']]);
    expect(w[0].d).toBeCloseTo(0.5, 6);
    imp.center = [5, 0, -5];
    expect(pinWarnings(fakeApp({ implants: [p, imp] }), p)).toEqual([]);
    // a root 0.6 mm beside the pin, in bone
    const root = fakeApp({ implants: [p], labelAt: (x, _y, z) => (x > 1.35 && x < 2 && z < -1 ? 3 : 0) });
    expect(pinWarnings(root, p).map((x) => x.with)).toEqual(['a tooth root (Lower teeth)']);
    // further than 1 mm: not flagged
    const far = fakeApp({ implants: [p], labelAt: (x, _y, z) => (x > 2 && z < -1 ? 3 : 0) });
    expect(pinWarnings(far, p)).toEqual([]);
  });
});
