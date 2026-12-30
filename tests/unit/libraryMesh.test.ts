// The library creator's mesh work: reducing a dense implant mesh as the build script does, finding
// its axis in a file that is not in the library frame, the corrections, and the units check.
import { describe, expect, it } from 'vitest';
import { MAX_TRIS, measureImplant } from '../../src/libraryFormat';
import { IndexedMesh, NO_CORRECTIONS, applyAffine, correctionTransform, decimate, detectAxis, unitsCheck } from '../../src/libraryMesh';

/** A dense threaded tapered implant (platform at z = 0, apex at z = -L), closed. */
function denseImplant(d: number, L: number, seg = 96, pitch = 0.1): IndexedMesh {
  const rings: [number, number][] = [[0, d / 2]];
  for (let z = -pitch, k = 0; z > -L + 0.05; z -= pitch, k++) {
    const t = -z / L;
    rings.push([z, d / 2 - 0.6 * t * t + (k % 2 ? 0.1 : -0.05)]);
  }
  rings.push([-L, d / 2 - 0.9]);
  const pos: number[] = [];
  for (const [z, r] of rings) for (let s = 0; s < seg; s++) pos.push(r * Math.cos((2 * Math.PI * s) / seg), r * Math.sin((2 * Math.PI * s) / seg), z);
  const top = pos.length / 3;
  pos.push(0, 0, 0);
  const bottom = pos.length / 3;
  pos.push(0, 0, -L);
  const idx: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let s = 0; s < seg; s++) {
      const a = i * seg + s, b = i * seg + ((s + 1) % seg), c = a + seg, e = b + seg;
      idx.push(a, c, b, b, c, e);
    }
  const last = (rings.length - 1) * seg;
  for (let s = 0; s < seg; s++) idx.push(top, s, (s + 1) % seg, bottom, last + ((s + 1) % seg), last + s);
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

/** Rotate around an axis by an angle (degrees) and move. */
function moved(m: IndexedMesh, axis: [number, number, number], deg: number, t: [number, number, number], scale = 1): IndexedMesh {
  const [x, y, z] = axis.map((v) => v / Math.hypot(...axis));
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  const R = [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
  const pos = new Float32Array(m.pos.length);
  for (let i = 0; i < pos.length; i += 3)
    for (let k = 0; k < 3; k++) pos[i + k] = scale * (R[k][0] * m.pos[i] + R[k][1] * m.pos[i + 1] + R[k][2] * m.pos[i + 2]) + t[k];
  return { pos, idx: m.idx };
}

const closed = (m: IndexedMesh) => {
  const edges = new Map<string, number>();
  for (let i = 0; i < m.idx.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const a = m.idx[i + j], b = m.idx[i + ((j + 1) % 3)];
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  return [...edges.values()].every((n) => n === 2);
};

describe('decimate', () => {
  const dense = denseImplant(4.5, 10);
  it('reduces a dense implant to at most MAX_TRIS triangles, keeping it closed and its measures', () => {
    expect(dense.idx.length / 3).toBeGreaterThan(15000);
    const progress: number[] = [];
    const r = decimate(dense, MAX_TRIS, (f) => progress.push(f));
    const T = r.idx.length / 3;
    expect(T).toBeLessThanOrEqual(MAX_TRIS);
    expect(T).toBeGreaterThan(MAX_TRIS * 0.8);
    expect(r.pos.length / 3).toBeLessThan(65536); // (the format's uint16 indices)
    expect(closed(r)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    // what the app measures hardly changes
    const a = measureImplant(dense.pos, 10), b = measureImplant(r.pos, 10);
    expect(b.zp).toBeCloseTo(a.zp, 1);
    expect(b.len).toBeCloseTo(a.len, 1);
    expect(Math.abs(b.dia - a.dia)).toBeLessThan(0.1);
    expect(Math.abs(b.apex - a.apex)).toBeLessThan(0.3);
  });
  it('leaves a mesh that is small enough as it is', () => {
    const small = denseImplant(4, 8, 24, 0.4);
    expect(decimate(small)).toBe(small);
  });
});

describe('axis and corrections', () => {
  const imp = denseImplant(4, 12, 48, 0.4);
  it('a file in the library frame is recognised as such', () => {
    const { axis, inFrame } = detectAxis(imp.pos);
    expect(axis[2]).toBeGreaterThan(0.99);
    expect(inFrame).toBe(true);
  });
  it('finds a tilted, moved implant’s axis and coronal end, and the corrections bring it into the frame', () => {
    const m = moved(imp, [1, 2, 0.5], 70, [12, -30, 5]);
    const { inFrame } = detectAxis(m.pos);
    expect(inFrame).toBe(false);
    const T = correctionTransform(m.pos, { ...NO_CORRECTIONS, axis: 'auto' });
    const back = applyAffine(m.pos, T);
    const a = measureImplant(imp.pos, 12), b = measureImplant(back, 12);
    expect(b.len).toBeCloseTo(a.len, 2);
    expect(b.dia).toBeCloseTo(a.dia, 1);
    expect(b.apex).toBeCloseTo(a.apex, 1);
    expect(b.zp).toBeCloseTo(0, 3);
    expect(detectAxis(back).inFrame).toBe(true);
  });
  it('flip turns it end over end; the platform level moves z = 0', () => {
    const flipped = applyAffine(imp.pos, correctionTransform(imp.pos, { ...NO_CORRECTIONS, flip: true }));
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 2; i < flipped.length; i += 3) (zmin = Math.min(zmin, flipped[i])), (zmax = Math.max(zmax, flipped[i]));
    expect(zmin).toBeCloseTo(0, 4);
    expect(zmax).toBeCloseTo(12, 4);
    const lowered = applyAffine(imp.pos, correctionTransform(imp.pos, { ...NO_CORRECTIONS, platform: -1 }));
    // (measured against a nominal 11 mm: the top 1 mm stands above the platform)
    expect(measureImplant(lowered, 11).top).toBeCloseTo(1, 3);
  });
  it('a chosen file axis, pointing to the wider end', () => {
    const m = moved(imp, [0, 1, 0], -90, [0, 0, 0]); // the coronal end now towards -x
    const back = applyAffine(m.pos, correctionTransform(m.pos, { ...NO_CORRECTIONS, axis: 'x' }));
    const a = measureImplant(imp.pos, 12), b = measureImplant(back, 12);
    expect(b.len).toBeCloseTo(a.len, 2);
    expect(b.dia).toBeCloseTo(a.dia, 2);
    expect(b.zp).toBeCloseTo(0, 3);
  });
});

describe('units check', () => {
  const imp = denseImplant(4, 10, 24, 0.4);
  it('millimetres pass', () => expect(unitsCheck(imp.pos, 10)).toBeNull());
  it('metres, centimetres and inches are told', () => {
    expect(unitsCheck(moved(imp, [0, 0, 1], 0, [0, 0, 0], 0.001).pos, 10)?.scale).toBe(1000);
    expect(unitsCheck(moved(imp, [0, 0, 1], 0, [0, 0, 0], 0.1).pos, 10)?.scale).toBe(10);
    expect(unitsCheck(moved(imp, [0, 0, 1], 0, [0, 0, 0], 1 / 25.4).pos, 10)?.scale).toBe(25.4);
    expect(unitsCheck(moved(imp, [0, 0, 1], 0, [0, 0, 0], 1000).pos, 10)?.scale).toBe(0.001);
  });
  it('without a nominal length only clear cases', () => {
    expect(unitsCheck(imp.pos, null)).toBeNull();
    expect(unitsCheck(moved(imp, [0, 0, 1], 0, [0, 0, 0], 0.001).pos, null)?.scale).toBe(1000);
  });
});
