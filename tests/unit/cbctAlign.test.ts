// Aligning a follow-up CBCT on one jaw, on made-up follow-ups of the demo volume whose true position
// is known: the head held differently, the mouth further open, another grey scale, a cyst that grew.
import { beforeAll, describe, expect, it } from 'vitest';
import { applyV, compose, invert, Affine } from '../../src/affine';
import { greyAt, isSureCbct } from '../../src/cbctAlign';
import { Prepared, alignJaw, biteOf, prepare } from '../../src/cbctJaw';
import { DEMO_FOLLOW_UPS, demoFollowUp } from '../../src/demoFollowUp';
import type { Frame, Vec3 } from '../../src/math';
import { createPhantom } from '../../src/phantom';
import { Volume } from '../../src/volume';
import { dist } from './helpers';

const F: Frame = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** points on the lower and the upper jaw of the demo volume (mm) */
const POINTS: Record<'upper' | 'lower', Vec3[]> = {
  lower: [[52, 20, 28], [31, 48, 25], [73, 48, 25], [26, 68, 30], [79, 68, 30]],
  upper: [[52, 20, 66], [31, 48, 66], [73, 48, 66], [26, 68, 68], [79, 68, 68]],
};
/** how far the found position is from the true one, at the points of the jaw */
const off = (T: Affine, truth: Affine, jaw: 'upper' | 'lower') => {
  const d = compose(T, invert(truth));
  return Math.max(...POINTS[jaw].map((p) => dist(applyV(d, p), p)));
};

let phantom: Volume;
let base: Prepared;
let six: ReturnType<typeof demoFollowUp>, year: ReturnType<typeof demoFollowUp>;
let pSix: Prepared, pYear: Prepared;
beforeAll(() => {
  phantom = createPhantom();
  base = prepare(phantom);
  six = demoFollowUp(phantom, DEMO_FOLLOW_UPS[0]);
  year = demoFollowUp(phantom, DEMO_FOLLOW_UPS[1]);
  pSix = prepare(six.vol);
  pYear = prepare(year.vol);
}, 120_000);

describe('aligning a follow-up CBCT', () => {
  it('finds the line between the jaws', () => {
    // the arches touch about 46 mm up, on a slightly tilted plane
    expect(Math.abs(biteOf(base, F) - 46.5)).toBeLessThan(3);
  });

  for (const jaw of ['upper', 'lower'] as const)
    it(`puts the ${jaw} jaw on the ${jaw} jaw, whatever the other one did`, () => {
      const seen: number[] = [];
      for (const [p, f] of [[pSix, six], [pYear, year]] as const) {
        const r = alignJaw({ base, other: p, frame: F, jaw, labels: null }, (x) => seen.push(x))!;
        expect(isSureCbct(r)).toBe(true);
        expect(off(r.T, f[jaw], jaw)).toBeLessThan(0.25);
        // … and the other jaw is really elsewhere: the mouth is open further
        const other = jaw === 'upper' ? 'lower' : 'upper';
        expect(off(r.T, f[other], other)).toBeGreaterThan(1.5);
      }
      expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...seen)).toBeLessThanOrEqual(1);
    }, 120_000);

  it('brings the grey values to the open CBCT’s scale', () => {
    const r = alignJaw({ base, other: pSix, frame: F, jaw: 'lower', labels: null })!;
    for (const g of [r, greyAt(base.grid, pSix.grid, base.grey, pSix.grey, six.lower)]) {
      expect(g.gain).toBeGreaterThan(0.78);
      expect(g.gain).toBeLessThan(0.92);
      // soft tissue and bone within a few per cent of the range
      for (const v of [60, 1500]) expect(Math.abs((v * 0.85 + 70 - g.offset) / g.gain - v)).toBeLessThan(120);
    }
  }, 60_000);

  it('fine-tunes from a position set by hand', () => {
    const start = compose([1, 0, 0, 1.5, 0, 1, 0, -1.5, 0, 0, 1, 1], year.lower);
    const r = alignJaw({ base, other: pYear, frame: F, jaw: 'lower', labels: null, start })!;
    expect(off(r.T, year.lower, 'lower')).toBeLessThan(0.25);
  }, 60_000);

  it('is not sure about another patient', () => {
    // another anatomy: the arch narrower in front and longer, the jaws of another height
    const { dims, spacing, extent: E } = phantom;
    const data = new Int16Array(phantom.data.length);
    let o = 0;
    for (let k = 0; k < dims[2]; k++)
      for (let j = 0; j < dims[1]; j++)
        for (let i = 0; i < dims[0]; i++) {
          const p = [i * spacing[0], j * spacing[1], k * spacing[2]];
          const y = p[1] * 0.86;
          data[o++] = phantom.sample([E[0] / 2 + (p[0] - E[0] / 2) * (1.22 - 0.003 * y), y, 46 + (p[2] - 46) * 1.13]);
        }
    const stranger = prepare(new Volume(dims, spacing, data, { ...phantom.info }));
    for (const jaw of ['upper', 'lower'] as const) {
      const r = alignJaw({ base, other: stranger, frame: F, jaw, labels: null });
      expect(r === null || !isSureCbct(r)).toBe(true);
    }
  }, 120_000);
});
