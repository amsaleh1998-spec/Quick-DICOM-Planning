import { describe, expect, it } from 'vitest';
import { PHANTOM, phantomSlices } from '../../src/phantom';

describe('demo phantom', () => {
  it('made in slabs (as the workers do) it is voxel for voxel the same as made in one go', () => {
    const { nx, ny } = PHANTOM;
    const whole = phantomSlices(0, 12);
    const parts = [phantomSlices(0, 5), phantomSlices(5, 9), phantomSlices(9, 12)];
    const joined = new Int16Array(nx * ny * 12);
    let o = 0;
    for (const p of parts) {
      joined.set(p, o);
      o += p.length;
    }
    expect(joined).toEqual(whole);
  });
});
