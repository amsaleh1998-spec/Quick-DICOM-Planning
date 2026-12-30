// Aligning a jaw without teeth: the scan of the gingiva on the edge between gum and air in the CBCT,
// the denture on the gingiva by its fitting surface.
import { describe, expect, it } from 'vitest';
import { Affine, applyV, axisAngle, compose, fromRot, invert } from '../../src/affine';
import { alignDenture, alignDentureOnCbct, alignGum, dentureSides, greysOf, tuneDenture, tuneGum } from '../../src/gingivaAlign';
import type { Vec3 } from '../../src/math';
import { vertexNormals } from '../../src/meshio';
import { SIZE, Tri, ctAt, dentureScan, gingivaScan, gumZ, lowerScan, offRidge } from './edentulous';
import { dist, makeVolume } from './helpers';

const H = 0.5;
const vol = makeVolume(SIZE.map((s) => s / H) as Vec3, H, ([x, y, z]) => ctAt(x, y, z));
const up: Vec3 = [0, 0, 1];
const surface = (t: Tri) => ({ ...t, nrm: vertexNormals(t.pos, t.idx) });
/** two scanner sessions: turned over and far away */
const A = fromRot(axisAngle([0.48, 0.6, 0.64], 2.3), [-80, 35, 140]);
const B = fromRot(axisAngle([-0.6, 0, 0.8], 1.9), [12, -60, 33]);

/** the farthest a place on the gums is from where it belongs, by a file -> world transform */
function off(T: Affine, toFile: Affine): number {
  let worst = 0;
  for (let x = 14; x <= 60; x += 4)
    for (let y = 16; y <= 54; y += 4) {
      if (offRidge(x, y) > 3) continue;
      const p: Vec3 = [x, y, gumZ(x, y)];
      worst = Math.max(worst, dist(applyV(compose(T, toFile), p), p));
    }
  return worst;
}

describe('a jaw without teeth', () => {
  const gum = surface(gingivaScan(A));

  it('tells air, soft tissue and bone apart by the CBCT’s own grey values', () => {
    const g = greysOf(vol);
    expect(g.air).toBeGreaterThan(-930);
    expect(g.air).toBeLessThan(-800);
    expect(g.soft).toBeGreaterThan(60);
    expect(g.soft).toBeLessThan(180);
    expect(g.edge).toBeCloseTo((g.air + g.soft) / 2, 5);
    expect(g.bone).toBeGreaterThan(g.soft + 100);
  });

  it('finds the gingiva scan on the gum–air edge from anywhere', async () => {
    const seen: number[] = [];
    const r = (await alignGum(vol, up, gum, (f) => seen.push(f)))!;
    expect(off(r.fit.T, A)).toBeLessThan(0.6);
    expect(r.sure).toBe(true);
    expect(r.fit.within05).toBeGreaterThan(0.85);
    expect(seen.at(-1)).toBe(1);
  }, 60_000);

  it('is not sure where the CBCT shows another jaw, and finds nothing without air', async () => {
    const other = makeVolume(SIZE.map((s) => s / H) as Vec3, H, ([x, y, z]) => ctAt(x, y, z + 7 * Math.sin(x / 7) * Math.cos(y / 9)));
    const r = await alignGum(other, up, gum);
    expect(r?.sure ?? false).toBe(false);
    // mouth closed: the tongue against the palate
    const closed = makeVolume(SIZE.map((s) => s / H) as Vec3, H, ([x, y, z]) => (z < gumZ(x, y) && z > gumZ(x, y) - 30 ? 110 : ctAt(x, y, z)));
    const c = await alignGum(closed, up, gum);
    expect(c?.sure ?? false).toBe(false);
  }, 90_000);

  it('fine-tunes a scan placed roughly by hand', () => {
    const rough = compose(fromRot(axisAngle([0, 1, 0], 0.03), [-0.4, 1, 0.3]), invert(A));
    expect(off(rough, A)).toBeGreaterThan(1.4);
    const r = tuneGum(vol, gum, rough)!;
    expect(off(r.T, A)).toBeLessThan(0.6);
    expect(r.sure).toBe(true);
  });

  it('lays the denture on the gingiva by its fitting surface', async () => {
    const r = (await alignDenture(gum, surface(dentureScan(B))))!;
    // denture file -> gingiva file -> world
    expect(off(compose(invert(A), r.T), B)).toBeLessThan(0.3);
    expect(r.sure).toBe(true);
  }, 60_000);

  it('finds the denture in the CBCT by its fitting surface alone', async () => {
    const den = surface(dentureScan(B));
    // the two sides, one facing up (the fitting surface), one down
    const facing = dentureSides(den).map((s) => applyV(fromRot(invert(B).filter((_, i) => i % 4 < 3), [0, 0, 0]), s.axis)[2]);
    expect(Math.max(...facing)).toBeGreaterThan(0.95);
    expect(Math.min(...facing)).toBeLessThan(-0.95);
    const r = (await alignDentureOnCbct(vol, up, den))!;
    expect(off(r.fit.T, B)).toBeLessThan(0.7);
    expect(r.sure).toBe(true);
    // and from a place a little off
    const rough = compose(fromRot(axisAngle([0, 1, 0], 0.03), [-0.4, 1, 0.3]), invert(B));
    const t = tuneDenture(vol, up, den, rough)!;
    expect(off(t.T, B)).toBeLessThan(0.7);
  }, 60_000);

  it('does not find a lower jaw as the denture', async () => {
    const r = await alignDentureOnCbct(vol, up, surface(lowerScan(B)));
    expect(r?.sure ?? false).toBe(false);
  }, 60_000);

  it('does not take a lower jaw for the denture', async () => {
    const r = await alignDenture(gum, surface(lowerScan(B)));
    expect(r?.sure ?? false).toBe(false);
  }, 60_000);
});
