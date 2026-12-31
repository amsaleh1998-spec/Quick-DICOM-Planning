// Detailed library meshes: sharp edges kept in 3D, a mesh drawn where its implant is, system files
// opened without unpacking everything, and the margins' distances measured again only when they change.
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createImplant } from '../../src/implant';
import { parseSystem } from '../../src/implantLibrary';
import { openSystem } from '../../src/libraryFormat';
import { Vec3, normalize, cross } from '../../src/math';
import { placed, viewProjection } from '../../src/meshgl';
import { creasedMesh } from '../../src/meshio';
import { LabelSource, safetyConflicts } from '../../src/safety';
import { readZip } from '../../src/zip';
import { makeTestImplantLibrary } from '../../scripts/make-test-implant-library.mjs';

/** the corners of every triangle, in order */
const soup = (m: { pos: Float32Array; idx: Uint32Array }) => [...m.idx].flatMap((i) => [...m.pos.subarray(i * 3, i * 3 + 3)]);

describe('creasedMesh', () => {
  it('a cube: flat faces up to their edges, the same triangles', () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
    const idx = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
    const c = creasedMesh(pos, idx);
    expect(soup(c)).toEqual(soup({ pos, idx }));
    expect(c.pos.length / 3).toBe(24); // each corner once per face
    for (let i = 0; i < c.nrm.length; i += 3) expect([...c.nrm.subarray(i, i + 3)].map(Math.abs).sort()).toEqual([0, 0, 1]);
  });

  it('a round surface stays smooth: no vertex is doubled', () => {
    const pos: number[] = [], idx: number[] = [];
    const N = 36, M = 5;
    for (let r = 0; r <= M; r++) for (let s = 0; s < N; s++) pos.push(Math.cos((2 * Math.PI * s) / N), Math.sin((2 * Math.PI * s) / N), r);
    for (let r = 0; r < M; r++)
      for (let s = 0; s < N; s++) {
        const a = r * N + s, b = r * N + ((s + 1) % N);
        idx.push(a, b, a + N, b, b + N, a + N);
      }
    const c = creasedMesh(Float32Array.from(pos), Uint32Array.from(idx));
    expect(c.pos.length).toBe(pos.length);
    for (let i = 0; i < c.pos.length; i += 3) expect(c.nrm[i] * c.pos[i] + c.nrm[i + 1] * c.pos[i + 1]).toBeGreaterThan(0.99);
  });
});

it('placed(): a mesh drawn by a frame lands where its world vertices do', () => {
  const e3 = normalize([0.2, -0.3, 1] as Vec3), e1 = normalize(cross(e3, [0, 1, 0])), e2 = cross(e3, e1);
  const f = { o: [10, 20, 30] as Vec3, e1, e2, e3 };
  const eye: Vec3 = [10, -60, 35];
  const mvp = viewProjection(eye, [1, 0, 0], [0, 0, 1], [0, 1, 0], 0.6, 1.5, 1, 1000);
  const at = placed(mvp, eye, f);
  const clip = (m: Float32Array, p: number[]) => [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  const p = [1.5, -2, 4];
  const w = [0, 1, 2].map((k) => f.o[k] + e1[k] * p[0] + e2[k] * p[1] + e3[k] * p[2]);
  clip(at.mvp, p).forEach((v, k) => expect(v).toBeCloseTo(clip(mvp, w)[k], 3));
  expect(Math.hypot(...at.eye.map((v, k) => v - p[k]))).toBeCloseTo(Math.hypot(...eye.map((v, k) => v - w[k])), 6);
});

describe('a system file', () => {
  const system = async () => {
    const lib = makeTestImplantLibrary();
    const entries = await readZip(lib.buffer as ArrayBuffer);
    const raw = inflateSync(entries.get('systems/testco-taper-tx.qdpi')!);
    return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  };
  it('unpacks a mesh when asked for, each time the same', async () => {
    const all = parseSystem(await system());
    const [unpack] = all.values();
    expect(typeof unpack).toBe('function');
    expect(unpack().pos.length).toBeGreaterThan(0);
    expect(unpack()).toEqual(unpack());
  });
  it('that is cut short is refused when opened', async () => {
    const buf = await system();
    expect(() => openSystem(buf.slice(0, buf.byteLength - 50))).toThrow(/incomplete/);
  });
});

it('the distance between two margins follows every move, and is not kept from before', () => {
  const none: LabelSource = { segments: [], labels: null, gs: [1, 1, 1], labelAt: () => 0 };
  const a = createImplant([0, 0, -5], [0, 0, -1], 4, 10), b = createImplant([6, 0, -5], [0, 0, -1], 4, 10);
  a.id = 1;
  b.id = 2;
  const gap = () => safetyConflicts([a, b], none, a, 1.5)[0]?.d;
  expect(gap()).toBeCloseTo(2, 2);
  expect(gap()).toBeCloseTo(2, 2);
  b.center = [5, 0, -5];
  expect(gap()).toBeCloseTo(1, 2);
  b.diameter = 5;
  expect(gap()).toBeCloseTo(0.5, 2);
  b.center = [9, 0, -5];
  expect(gap()).toBeUndefined();
  expect(safetyConflicts([a, b], none, b, 3)[0].d).toBeCloseTo(4.5, 2);
});
