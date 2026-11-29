import { describe, expect, it } from 'vitest';
import { BRICK, makeVolumeTexture } from '../../src/volumeTexture';

describe('3D volume texture', () => {
  it('a brick’s maximum covers every texel a trilinear sample in it reads (empty-space skipping)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    for (const [nx, ny, nz, f] of [[37, 29, 21, 1], [50, 41, 33, 2]]) {
      const src = new Int16Array(nx * ny * nz);
      for (let i = 0; i < src.length; i++) src[i] = Math.round((rnd() - 0.7) * 3000);
      const tx = Math.ceil(nx / f), ty = Math.ceil(ny / f), tz = Math.ceil(nz / f);
      const t = makeVolumeTexture(src, nx, ny, f, tx, ty, tz);
      const [bx, by] = t.bdims;
      const texel = (i: number, j: number, k: number) => src[Math.min(nz - 1, k * f) * nx * ny + Math.min(ny - 1, j * f) * nx + Math.min(nx - 1, i * f)];
      for (let n = 0; n < 4000; n++) {
        // a sample point in texel units (texel centres at whole numbers), up to the last texel
        const u = [rnd() * (tx - 1), rnd() * (ty - 1), rnd() * (tz - 1)];
        const b = u.map((x) => Math.floor(x / BRICK));
        const max = t.bricks[(b[2] * by + b[1]) * bx + b[0]];
        for (let c = 0; c < 8; c++) {
          const i = Math.min(tx - 1, Math.floor(u[0]) + (c & 1)), j = Math.min(ty - 1, Math.floor(u[1]) + ((c >> 1) & 1)), k = Math.min(tz - 1, Math.floor(u[2]) + ((c >> 2) & 1));
          // the half-float value is within 0.1 % of the voxel
          expect(texel(i, j, k)).toBeLessThanOrEqual(max + Math.abs(max) * 0.001 + 1);
        }
      }
      // the half floats themselves: every f-th voxel
      expect(t.half.length).toBe(tx * ty * tz);
    }
  });
});
