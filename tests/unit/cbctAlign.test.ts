// Aligning a follow-up CBCT on one jaw, on made-up follow-ups of the demo volume whose true position
// is known: the head held differently, the mouth further open, another grey scale, a cyst that grew –
// and one as another machine would write it: a scale that is not Hounsfield and ends where metal begins,
// crowns with streaks, noise where the reconstructed field ends.
import { beforeAll, describe, expect, it } from 'vitest';
import { applyV, compose, invert, Affine } from '../../src/affine';
import { greyAt, isSureCbct, sawJaw } from '../../src/cbctAlign';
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

/**
 * A scan as another machine writes it: its own grey scale (× 2.6 + 300, far from Hounsfield) that ends
 * at 7000, metal crowns on some teeth with streaks through their slices, and – below `floor` mm – pure
 * noise from the darkest to the brightest value outside the reconstructed circle.
 */
function otherMachine(v: Volume, crowns: Vec3[], floor: number): Volume {
  const [nx, ny, nz] = v.dims, sp = v.spacing;
  const out = new Int16Array(v.data.length);
  let seed = 11;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const cx = (nx * sp[0]) / 2, cy = (ny * sp[1]) / 2, field = 0.3 * nx * sp[0];
  let o = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, o++) {
        const x = i * sp[0], y = j * sp[1], z = k * sp[2];
        if (z < floor && Math.hypot(x - cx, y - cy) > field) {
          out[o] = -1000 + Math.round(rnd() ** 2 * 8000);
          continue;
        }
        let g = v.data[o] * 2.6 + 300 + (rnd() - 0.5) * 240;
        for (const c of crowns) {
          const r = Math.hypot(x - c[0], y - c[1]), dz = Math.abs(z - c[2]);
          if (dz < 3.2 && r < 3.6) g = 9000;
          // streaks: bright and dark rays in the slices the metal is in
          else if (dz < 3.2) g += (1500 * Math.cos(11 * Math.atan2(y - c[1], x - c[0]))) / (1 + r / 9);
        }
        out[o] = Math.max(-1000, Math.min(7000, Math.round(g)));
      }
  return new Volume(v.dims, sp, out, { ...v.info });
}

describe('a follow-up CBCT from another machine', () => {
  let odd: Prepared;
  const FLOOR = 9;
  beforeAll(() => {
    // crowns on four upper and three lower teeth, where they are in the follow-up
    const up = invert(six.upper), low = invert(six.lower);
    const crowns = [
      ...([[31, 44, 50], [73, 44, 50], [26, 62, 50], [79, 62, 50]] as Vec3[]).map((p) => applyV(up, p)),
      ...([[33, 44, 42], [71, 44, 42], [27, 62, 42]] as Vec3[]).map((p) => applyV(low, p)),
    ];
    odd = prepare(otherMachine(six.vol, crowns, FLOOR));
  }, 120_000);

  it('leaves out where the scan holds no picture, and the metal', () => {
    const { grid: g } = odd;
    const count = (what: number, k0: number, k1: number) => {
      let n = 0;
      for (let o = k0 * g.nx * g.ny; o < k1 * g.nx * g.ny; o++) if (g.bad![o] === what) n++;
      return n;
    };
    const layers = Math.floor(FLOOR / g.step[2]);
    // most of the lowest layers (all but the circle), nothing higher up (a block or two at the edge)
    expect(count(1, 0, layers)).toBeGreaterThan(0.6 * layers * g.nx * g.ny);
    expect(count(1, layers + 3, g.nz)).toBe(0);
    // seven crowns of 3.6 mm radius, 6.4 mm high – and what else lies where this scale ends (enamel,
    // the brightest of the streaks), but no more than that: a per cent of the scan at most
    const crown = (Math.PI * 3.6 * 3.6 * 6.4) / (g.step[0] * g.step[1] * g.step[2]);
    expect(count(2, 0, g.nz)).toBeGreaterThan(5 * crown);
    expect(count(2, 0, g.nz)).toBeLessThan(0.01 * g.nx * g.ny * g.nz);
    // an ordinary scan: nothing of either
    expect(base.grid.bad?.some((x) => x === 1) ?? false).toBe(false);
  });

  it('tells soft tissue and bone by the picture, whatever the scale', () => {
    // the same anatomy on a scale × 2.6 × 0.85 (+ 300 + 2.6 × 70): where bone begins is where it did
    const k = 2.6 * 0.85, d = 300 + 2.6 * 70;
    const edge = (g: { soft: number; bone: number }) => (g.soft + g.bone) / 2;
    expect(Math.abs((odd.grey.soft - d) / k - base.grey.soft)).toBeLessThan(80);
    expect(Math.abs((edge(odd.grey) - d) / k - edge(base.grey)) / (edge(base.grey) - base.grey.soft)).toBeLessThan(0.3);
  });

  for (const jaw of ['upper', 'lower'] as const)
    it(`puts the ${jaw} jaw on the ${jaw} jaw all the same – whichever of the two is open`, () => {
      // (whatever points are drawn: the right place must not be a matter of luck)
      for (const seed of [7, 3]) {
        const r = alignJaw({ base, other: odd, frame: F, jaw, labels: null, seed })!;
        expect(sawJaw(r)).toBe(true);
        expect(off(r.T, six[jaw], jaw)).toBeLessThan(0.3);
        expect(isSureCbct(r)).toBe(true);
      }
      const back = alignJaw({ base: odd, other: base, frame: F, jaw, labels: null })!;
      expect(off(invert(back.T), six[jaw], jaw)).toBeLessThan(0.3);
      expect(isSureCbct(back)).toBe(true);
    }, 180_000);
});

