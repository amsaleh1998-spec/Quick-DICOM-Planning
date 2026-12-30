// A made-up upper jaw without teeth: its CBCT (gums against air, the cheek against the outside of the
// ridge, bone and the nose above), the scan of its gingiva, a denture on it and a lower jaw biting on
// that. World mm, +x left, +y back, +z up.
import type { Affine } from '../../src/affine';
import { applyV } from '../../src/affine';
import type { Vec3 } from '../../src/math';

export const SIZE: Vec3 = [74, 70, 42];

/** how far outside the ridge's line (mm; negative: towards the palate) */
export function offRidge(x: number, y: number): number {
  const dx = (x - 37) / (x > 37 ? 23 : 22), dy = Math.min(0, (y - 50) / 35);
  return (Math.hypot(dx, dy) - 1) * 24;
}
/** the gums' surface */
export function gumZ(x: number, y: number): number {
  const d = offRidge(x, y);
  const bump = (cx: number, cy: number, r: number, h: number) => h * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / r ** 2);
  const vault = d < 0 ? 5 * Math.min(1, (d / 20) ** 2) : 0;
  return 20 - 8 * Math.exp(-((d / 5) ** 2)) + vault + bump(37, 17, 3, -1.2) + bump(56, 42, 5, -1.5) + bump(19, 30, 4, 1.8) + bump(33, 27, 2.5, -0.9) + bump(41, 23, 2.5, -0.8) + bump(16, 48, 4, -1);
}

/** The CBCT's value at a place (mm). */
export function ctAt(x: number, y: number, z: number): number {
  const s = gumZ(x, y), d = offRidge(x, y);
  const noise = ((Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453) % 1) * 90;
  let v = 120;
  if (z < s) v = d > 5.5 && z > s - 9 ? 100 : -870;
  else if (z > s + 2.5 && z < 33 && d < 4) v = 1150;
  else if (z > 35 && d < -8) v = -880;
  return Math.round(v + noise);
}

export interface Tri {
  pos: Float32Array;
  idx: Uint32Array;
}

/** A sheet over the places `inside`, facing up or down. */
function sheet(z: (x: number, y: number) => number, inside: (x: number, y: number) => boolean, up: boolean, step = 0.6) {
  const pos: number[] = [], idx: number[] = [], id = new Map<string, number>();
  const nx = Math.floor(SIZE[0] / step), ny = Math.floor(SIZE[1] / step);
  const at = (i: number, j: number) => {
    const k = `${i},${j}`;
    let v = id.get(k);
    if (v === undefined) id.set(k, (v = pos.length / 3)), pos.push(i * step, j * step, z(i * step, j * step));
    return v;
  };
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (![[0, 0], [1, 0], [0, 1], [1, 1]].every(([a, b]) => inside((i + a) * step, (j + b) * step))) continue;
      const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
      idx.push(...(up ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
    }
  return { pos, idx };
}
const moved = (pos: number[], T: Affine): Float32Array => {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) out.set(applyV(T, [pos[i], pos[i + 1], pos[i + 2]]), i);
  return out;
};

const inDenture = (x: number, y: number) => offRidge(x, y) < 4.5 && y < 56;
/** the denture's outside: its base 2 mm thick, teeth along the ridge */
const outside = (x: number, y: number) => gumZ(x, y) - 2 - 6 * Math.exp(-((offRidge(x, y) / 3.5) ** 2)) * (1 + 0.12 * Math.sin((x + y) * 0.9));

/** The scans in the scanner's coordinates (`T`: world -> file). */
export function gingivaScan(T: Affine): Tri {
  // (a ragged edge, further out than the denture)
  const s = sheet(gumZ, (x, y) => offRidge(x, y) < 6 + Math.sin(x * 0.8) && y < 60 + Math.sin(x), false);
  return { pos: moved(s.pos, T), idx: Uint32Array.from(s.idx) };
}
export function dentureScan(T: Affine): Tri {
  const inner = sheet(gumZ, inDenture, true), outer = sheet(outside, inDenture, false);
  const n = inner.pos.length / 3;
  const idx = [...inner.idx, ...outer.idx.map((v) => v + n)];
  // the border between the two
  const edges = new Set<string>();
  for (let t = 0; t < inner.idx.length; t += 3) for (let k = 0; k < 3; k++) edges.add(`${inner.idx[t + k]},${inner.idx[t + ((k + 1) % 3)]}`);
  for (const e of edges) {
    const [a, b] = e.split(',').map(Number);
    if (!edges.has(`${b},${a}`)) idx.push(b, a, a + n, b, a + n, b + n);
  }
  return { pos: moved([...inner.pos, ...outer.pos], T), idx: Uint32Array.from(idx) };
}
export function lowerScan(T: Affine): Tri {
  const s = sheet((x, y) => 3.4 + 0.7 * Math.sin((x + y) * 0.9) - 8 * (1 - Math.exp(-((offRidge(x, y) / 3) ** 2))), (x, y) => Math.abs(offRidge(x, y)) < 6 && y < 54, true);
  return { pos: moved(s.pos, T), idx: Uint32Array.from(s.idx) };
}
