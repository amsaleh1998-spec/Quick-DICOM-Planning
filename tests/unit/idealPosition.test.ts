// Ideal tooth position from the jaw scans: the arch read from a scan, teeth put back into spaces.
// The patients are made up: the library's crowns on a jaw of another size, turned in the scanner,
// standing in a ridge of gum; the teeth that were left out tell where the missing ones belong.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jawOf, jawOrder, parseLibrary, unpackLibrary, type Jaw } from '../../src/waxup/library';
import { Surface, nameArch, readArch, surveyArch } from '../../src/waxup/archScan';
import { idealTeeth } from '../../src/waxup/idealPose';
import { Affine, applyV, axisAngle, compose, fromRot } from '../../src/affine';
import { ArchCurve } from '../../src/curve';
import { Frame, Vec3, length, sub } from '../../src/math';
import { demoLowerJaw } from '../../src/demoJaw';

const lib = parseLibrary(await unpackLibrary(JSON.parse(readFileSync('public/library/teeth-bodyparts3d.json', 'utf8'))));
const F: Frame = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** a head turned and tilted a little, its arch wider and shorter than the library's */
const turn = (axis: Vec3, deg: number) => fromRot(axisAngle(axis, (deg * Math.PI) / 180), [0, 0, 0]);
const head: Affine = compose([1, 0, 0, 12, 0, 1, 0, -30, 0, 0, 1, 45], compose(turn([0, 0, 1], 6), compose(turn([1, 0, 0], 7), [1.05, 0, 0, 0, 0, 0.97, 0, 0, 0, 0, 1, 0])));
/** the upper front teeth stand ahead of the lower ones (the library sets both jaws' front at y = 0) */
const patient: Record<Jaw, Affine> = { lower: head, upper: compose(head, [1, 0, 0, 0, 0, 1, 0, -2.4, 0, 0, 1, 0]) };

const moved = (M: Affine, p: ArrayLike<number>) => {
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) o.set(applyV(M, [p[i], p[i + 1], p[i + 2]]), i);
  return o;
};

/** ridge of gum along the library arch, a half tube below the occlusal plane; `pads`: rising nearly to it at the ends */
function gum(jaw: Jaw, pads = false): Surface {
  const c = new ArchCurve(lib.arch[jaw]);
  const up = jaw === 'lower' ? 1 : -1;
  const pos: number[] = [], idx: number[] = [];
  const n = 120, m = 12;
  for (let i = 0; i <= n; i++) {
    const cp = c.at((c.length * i) / n);
    const end = (Math.min(i, n - i) * c.length) / n;
    const below = pads ? 0.5 + 6 * Math.min(1, Math.max(0, (end - 8) / 6)) : 6.5;
    for (let k = 0; k <= m; k++) {
      const a = (Math.PI * k) / m;
      const r = Math.cos(a) * 6.5;
      pos.push(cp.p[0] + cp.n[0] * r, cp.p[1] + cp.n[1] * r, up * (-below - 4 + 4 * Math.sin(a)));
    }
  }
  for (let i = 0; i < n; i++)
    for (let k = 0; k < m; k++) {
      const a = i * (m + 1) + k, b = a + m + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  return { pos: moved(patient[jaw], pos), idx: Uint32Array.from(idx) };
}
const crowns = (jaw: Jaw, without: number[], pads = false): Surface[] => [
  gum(jaw, pads),
  ...jawOrder(jaw)
    .filter((f) => f % 10 !== 8 && !without.includes(f))
    .map((f) => ({ pos: moved(patient[jaw], lib.teeth.get(f)!.pos), idx: lib.teeth.get(f)!.idx })),
];
const centre = (T: Affine, fdi: number) => applyV(T, lib.teeth.get(fdi)!.centroid);
const off = (T: Affine, fdi: number) => length(sub(centre(T, fdi), centre(patient[jawOf(fdi)], fdi)));

describe('reading the arch from jaw scans', () => {
  it('numbers the teeth of both jaws and leaves the spaces open', () => {
    const sv = surveyArch({ lib, F, scans: { upper: crowns('upper', [15, 24]), lower: crowns('lower', [36]) } })!;
    const r = nameArch(sv, lib);
    expect(r.jaws.upper.teeth.map((t) => t.fdi)).toEqual([17, 16, 14, 13, 12, 11, 21, 22, 23, 25, 26, 27]);
    expect(r.jaws.lower.teeth.map((t) => t.fdi)).toEqual([47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 37]);
  });

  it('finds nothing to go by in a scan without crowns', () => {
    expect(readArch({ lib, F, scans: { lower: [gum('lower')] } })).toBeNull();
  });

  it('reads the realistic demo jaw and its space', async () => {
    const d = await demoLowerJaw();
    const r = readArch({ lib, F, scans: { lower: [{ pos: d.pos, idx: d.idx }] }, wanted: [36] })!;
    expect(r.jaws.lower.teeth.map((t) => t.fdi)).not.toContain(36);
    const [t] = idealTeeth([36], { lib, reading: r, placed: [] });
    expect(t.site).toBe('between');
    const c = centre(t.T, 36);
    expect(Math.hypot(c[0] - d.gap.center[0], c[1] - d.gap.center[1])).toBeLessThan(1.5);
  });
});

describe('ideal position', () => {
  const place = (missing: number[], jaws: Jaw[] = ['upper', 'lower']) => {
    const scans = Object.fromEntries(jaws.map((j) => [j, crowns(j, missing)]));
    const reading = readArch({ lib, F, scans, wanted: missing })!;
    return idealTeeth(missing, { lib, reading, placed: [] });
  };

  it('puts single missing teeth back where they stood', () => {
    // (front teeth: where a crown's middle lies is read less exactly than for a molar)
    for (const [fdi, mm] of [[36, 1], [44, 1], [24, 1], [11, 1.5]]) {
      const [t] = place([fdi], [jawOf(fdi)]);
      expect(t.site, String(fdi)).toBe('between');
      expect(off(t.T, fdi), String(fdi)).toBeLessThan(mm);
    }
  });

  it('stays near that place when it closes onto the antagonist', () => {
    // (these made-up jaws do not interlock as a patient's bite does: the tooth gives way a little)
    for (const fdi of [36, 24, 11]) expect(off(place([fdi])[0].T, fdi), String(fdi)).toBeLessThan(1.6);
  });

  it('puts neighbouring missing teeth back in order, side by side', () => {
    const found = place([45, 46]);
    for (const t of found) expect(off(t.T, t.fdi), String(t.fdi)).toBeLessThan(1.5);
  });

  it('extends the arch beyond the last tooth', () => {
    const [t] = place([37]);
    expect(t.site).toBe('end');
    expect(off(t.T, 37)).toBeLessThan(2);
  });

  it('closes onto the antagonist without reaching into it, and works without one', () => {
    const [w] = place([36]);
    expect(w.contact).toBe(true);
    const [o] = place([36], ['lower']);
    expect(o.contact).toBeNull();
    expect(off(o.T, 36)).toBeLessThan(1.2);
  });

  it('does not take the gum pad behind the last tooth for a molar', () => {
    const missing = [47, 46];
    const reading = readArch({ lib, F, scans: { lower: crowns('lower', missing, true) }, wanted: [46] })!;
    expect(reading.jaws.lower.teeth.map((t) => t.fdi)).not.toContain(47);
    const [t] = idealTeeth([46], { lib, reading, placed: [] });
    expect(t.site).toBe('end');
    expect(off(t.T, 46)).toBeLessThan(2.5);
  });

  it('takes teeth already set up for neighbours', () => {
    const reading = readArch({ lib, F, scans: { lower: crowns('lower', [45, 46]) }, wanted: [45, 46] })!;
    const q = lib.teeth.get(46)!;
    const [t] = idealTeeth([45], { lib, reading, placed: [{ fdi: 46, T: patient.lower, pos: q.pos, idx: q.idx }] });
    expect(t.site).toBe('between');
    expect(off(t.T, 45)).toBeLessThan(1.3);
    expect(jawOf(t.fdi)).toBe('lower');
  });
});
