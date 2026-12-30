// The 3D view's volume texture: the voxels as half floats (every f-th voxel when the volume is too
// large for the texture), and for empty-space skipping the largest value of every brick of 8
// texels a side. Made in a background worker (src/volumeTexWorker.ts) – here only the arithmetic.

/** Texels per brick side. */
export const BRICK = 8;

let halfLut: Uint16Array | null = null;
let halfValue: Float32Array | null = null;
/** float16 bit patterns for every int16 value, and the value each stands for */
function luts(): { lut: Uint16Array; value: Float32Array } {
  if (halfLut && halfValue) return { lut: halfLut, value: halfValue };
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  halfLut = new Uint16Array(65536);
  halfValue = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    f32[0] = i - 32768;
    const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    const e = ((x >>> 23) & 0xff) - 127 + 15;
    const m = x & 0x7fffff;
    let h: number;
    if (f32[0] === 0) h = 0;
    else if (e <= 0) h = sign;
    else if (e >= 31) h = sign | 0x7c00;
    else h = sign | (e << 10) | ((m + 0x1000) >> 13); // round
    halfLut[i] = h;
    // the value the GPU reads back from those bits
    const he = (h >> 10) & 0x1f;
    const hm = h & 0x3ff;
    const mag = he === 0 ? hm * 2 ** -24 : he === 31 ? Infinity : (1 + hm / 1024) * 2 ** (he - 15);
    halfValue[i] = h & 0x8000 ? -mag : mag;
  }
  return { lut: halfLut, value: halfValue };
}

export interface VolumeTexture {
  /** half-float bit patterns, tx × ty × tz */
  half: Uint16Array;
  /** per brick: the largest value the texture holds there – texels 8b … 8b + 9 on each axis, the
   *  neighbours a trilinear sample anywhere in the brick reads */
  bricks: Float32Array;
  bdims: [number, number, number];
}

/** The texture of a volume (every f-th voxel), tx × ty × tz texels. */
export function makeVolumeTexture(
  src: Int16Array,
  nx: number,
  ny: number,
  f: number,
  tx: number,
  ty: number,
  tz: number,
): VolumeTexture {
  const { lut, value } = luts();
  const half = new Uint16Array(tx * ty * tz);
  const nxy = nx * ny;
  let o = 0;
  for (let k = 0; k < tz; k++) {
    for (let j = 0; j < ty; j++) {
      const row = k * f * nxy + j * f * nx;
      for (let i = 0; i < tx; i++) half[o++] = lut[src[row + i * f] + 32768];
    }
  }
  // brick maxima: per texel row the largest over each brick's span (x), then into the bricks of
  // that row (y) and slice (z) – a texel belongs to the brick it lies in and, as its +1 neighbour, to
  // the one before when it is the first or second of its brick
  const bx = Math.ceil(tx / BRICK), by = Math.ceil(ty / BRICK), bz = Math.ceil(tz / BRICK);
  const bricks = new Float32Array(bx * by * bz).fill(-Infinity);
  const owners = (t: number): [number, number] => {
    const b = Math.floor(t / BRICK);
    return [t % BRICK <= 1 && t >= BRICK ? b - 1 : b, b];
  };
  for (let k = 0; k < tz; k++) {
    const [ka, kb] = owners(k);
    for (let j = 0; j < ty; j++) {
      const [ja, jb] = owners(j);
      const row = k * f * nxy + j * f * nx;
      for (let b = 0; b < bx; b++) {
        const i1 = Math.min(tx, b * BRICK + BRICK + 2);
        let m = -Infinity;
        for (let i = b * BRICK; i < i1; i++) {
          const v = value[src[row + i * f] + 32768];
          if (v > m) m = v;
        }
        for (let kk = ka; kk <= kb; kk++)
          for (let jj = ja; jj <= jb; jj++) {
            const q = (kk * by + jj) * bx + b;
            if (m > bricks[q]) bricks[q] = m;
          }
      }
    }
  }
  return { half, bricks, bdims: [bx, by, bz] };
}
