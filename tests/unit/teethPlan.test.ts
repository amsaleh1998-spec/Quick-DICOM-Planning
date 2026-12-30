// The teeth model around the network (a stand-in network, made-up volumes): the last layer applied
// after blending the features, finding the teeth, crumbs, crowns sorted into the jaws, and the
// results of the two models combined.
import { describe, expect, it } from 'vitest';
import { CROWNS_LOWER, CROWNS_UPPER, PULP_LOWER, PULP_UPPER, isTeethModelClass, isToothClass, jawOfClass, mergeAi } from '../../src/ai/aiClasses';
import { DsEngine, Head, boxStats } from '../../src/ai/dsEngine';
import type { NetPlan } from '../../src/ai/dsPlan';
import { TEETH_CLASSES, TEETH_LABELS, TEETH_LUT, TEETH_NET, dropCrumbs, joinSplit, sortCrowns, teethBox } from '../../src/ai/teethPlan';
import { Segmentation } from '../../src/segment';
import type { Vec3 } from '../../src/math';
import { Volume } from '../../src/volume';

const N: [number, number, number] = [40, 40, 40];
const at = (x: number, y: number, z: number) => x + N[0] * (y + N[1] * z);
const block = (cls: Uint8Array, c: number, lo: number[], hi: number[]) => {
  for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) cls[at(x, y, z)] = c;
};
const count = (cls: Uint8Array) => {
  const n = new Array<number>(256).fill(0);
  for (const c of cls) n[c]++;
  return n;
};

describe('teeth model: classes', () => {
  it('maps the network’s 78 classes to teeth by FDI number, pulps by jaw', () => {
    expect(TEETH_LUT.length).toBe(TEETH_CLASSES);
    // dataset.json: 11 = fdi11, 18 = fdi18, 19 = fdi21, 32 = fdi36, 42 = fdi48; 46 = pulp fdi111, 67 = pulp fdi136
    expect([11, 18, 19, 32, 42].map((c) => TEETH_LUT[c])).toEqual([11, 18, 21, 36, 48]);
    expect([TEETH_LUT[46], TEETH_LUT[67]]).toEqual([PULP_UPPER, PULP_LOWER]);
    expect([0, 1, 2, 3, 7, 43, 45].map((c) => TEETH_LUT[c])).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(TEETH_LABELS.filter((l) => isToothClass(l.cls)).length).toBe(32);
    expect([13, 27, 31, 48].map(jawOfClass)).toEqual(['upper', 'upper', 'lower', 'lower']);
  });
});

describe('teeth model: engine', () => {
  // 4 features, 5 classes; the plan of the real model with a small patch
  const plan: NetPlan = { ...TEETH_NET, patch: [16, 24, 24], channels: 4 };
  const head: Head = { classes: 5, weights: Float32Array.from([2, 0, 0, 0, -1, 4, 0, 0, -1, 0, 8, 0, -1, 0, 0, 9, 0, 1, 1, 0]), bias: Float32Array.from([3, -2, -2, -6, -9]), air: Float32Array.from([5, 0, 0, 0]) };

  it('applies the last layer after blending: same labels as a network that gives classes; right is right', () => {
    const dims = N, sp: Vec3 = [0.5, 0.5, 0.5];
    const data = new Int16Array(dims[0] * dims[1] * dims[2]);
    // brighter towards the head and to the patient's right (LPS: x grows to the left)
    for (let z = 0; z < 40; z++) for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) data[at(x, y, z)] = z * 40 + (39 - x) * 5;
    const hi: Vec3 = [19.5, 19.5, 19.5];
    const stats = boxStats(data, dims, sp, [0, 0, 0], hi);
    let sum = 0;
    for (const v of data) sum += v;
    expect(stats.mean).toBeCloseTo(sum / data.length, 6);
    const label = { nx: 40, ny: 40, nz: 40, gs: sp };
    const inp = { data, dims, spacing: sp, roiLo: [0, 0, 0] as Vec3, roiHi: hi, step: 0.5, label };
    const feats = new DsEngine(inp, { plan, stats, head });
    const direct = new DsEngine(inp, { plan: { ...plan, channels: 5 }, stats });
    expect(feats.grid.ax).toEqual([2, 1, 0]);
    expect(feats.grid.sg).toEqual([1, -1, -1]); // up, to the front, to the right
    expect(feats.tiles.length).toBeGreaterThan(4);
    const x = new Float32Array(16 * 24 * 24);
    const f = new Float32Array(4 * x.length), c = new Float32Array(5 * x.length);
    for (const t of feats.tiles) {
      expect(feats.fillTile(t, x)).toBe(true);
      for (let i = 0; i < x.length; i++) {
        // features: three steps of the grey value
        const v = [1, Math.max(0, x[i] + 1), Math.max(0, x[i]), Math.max(0, 2 * x[i] - 1)];
        for (let k = 0; k < 4; k++) f[k * x.length + i] = v[k];
        for (let q = 0; q < 5; q++) c[q * x.length + i] = head.bias[q] + v.reduce((s, w, k) => s + w * head.weights[q * 4 + k], 0);
      }
      feats.addTile(t, f);
      direct.addTile(t, c);
    }
    const a = feats.finish(), b = direct.finish();
    let differ = 0;
    for (let i = 0; i < a.cls.length; i++) if (a.cls[i] !== b.cls[i]) differ++;
    expect(differ).toBeLessThan(a.cls.length * 0.002); // (rounding at the borders between classes)
    expect(new Set(a.cls).size).toBeGreaterThan(2);
  });

  it('takes an empty tile as background', () => {
    const data = new Int16Array(40 * 40 * 40).fill(-1000);
    const label = { nx: 40, ny: 40, nz: 40, gs: [0.5, 0.5, 0.5] as Vec3 };
    const e = new DsEngine({ data, dims: N, spacing: [0.5, 0.5, 0.5], roiLo: [0, 0, 0], roiHi: [19.5, 19.5, 19.5], step: 1, label }, { plan, stats: { mean: 0, std: 1 }, head });
    const x = new Float32Array(16 * 24 * 24);
    for (const t of e.tiles) e.addTile(t, e.fillTile(t, x) ? new Float32Array(4 * x.length) : null);
    expect(e.finish().counts[0]).toBe(40 ** 3);
  });
});

describe('teeth model: around the network', () => {
  it('finds the box of the teeth, not of a speck elsewhere', () => {
    const cls = new Uint8Array(40 ** 3);
    block(cls, 11, [10, 12, 14], [20, 20, 22]);
    block(cls, 36, [12, 12, 24], [18, 22, 30]);
    block(cls, 41, [1, 1, 1], [2, 2, 2]);
    expect(teethBox(cls, N, [1, 1, 1], 5)).toEqual({ lo: [5, 7, 9], hi: [25, 27, 35] });
    expect(teethBox(new Uint8Array(40 ** 3), N, [1, 1, 1])).toBeNull();
  });

  it('drops crumbs of a tooth, keeps a tooth in two large pieces', () => {
    const cls = new Uint8Array(40 ** 3);
    block(cls, 22, [10, 10, 5], [15, 15, 12]);
    block(cls, 22, [10, 10, 15], [15, 15, 20]);
    block(cls, 22, [30, 30, 30], [31, 31, 30]);
    const n = count(cls);
    dropCrumbs(cls, N, [1, 1, 1], n);
    expect(cls[at(30, 30, 30)]).toBe(0);
    expect(n[22]).toBe(6 * 6 * 8 + 6 * 6 * 6);
    expect(n).toEqual(count(cls));
  });

  it('joins one tooth numbered twice, leaves neighbours that only touch', () => {
    const cls = new Uint8Array(40 ** 3);
    block(cls, 17, [5, 5, 5], [14, 14, 18]);
    block(cls, 18, [15, 5, 5], [23, 14, 18]); // the other half of the same block
    block(cls, 36, [5, 25, 5], [14, 34, 18]);
    block(cls, 37, [16, 25, 5], [25, 34, 18]);
    block(cls, 37, [15, 28, 14], [15, 31, 17]); // a contact point
    block(cls, 11, [30, 5, 5], [33, 12, 18]);
    block(cls, 21, [34, 5, 5], [37, 12, 18]); // (over the midline: never one tooth)
    const n = count(cls);
    joinSplit(cls, N, [1, 1, 1], n);
    expect(n).toEqual(count(cls));
    expect([n[17], n[18]]).toEqual([19 * 10 * 14, 0]);
    expect([36, 37, 11, 21].every((c) => n[c] > 400)).toBe(true);
  });

  it('gives a crown to the jaw of the tooth it sits on, also where crowns of both jaws touch', () => {
    const cls = new Uint8Array(40 ** 3);
    block(cls, 46, [10, 10, 5], [15, 15, 12]);
    block(cls, 16, [10, 10, 24], [15, 15, 32]);
    block(cls, CROWNS_UPPER, [10, 10, 13], [15, 15, 23]); // both crowns in one piece
    block(cls, CROWNS_UPPER, [30, 10, 6], [32, 12, 8]); // on no tooth, at the height of the lower ones
    const n = count(cls);
    sortCrowns(cls, N, n);
    expect(cls[at(12, 12, 14)]).toBe(CROWNS_LOWER);
    expect(cls[at(12, 12, 22)]).toBe(CROWNS_UPPER);
    expect(cls[at(31, 11, 7)]).toBe(CROWNS_LOWER);
    expect(n).toEqual(count(cls));
  });
});

describe('both models together', () => {
  const jaws = Uint8Array.from([1, 1, 3, 3, 3, 0, 4, 2, 0]);
  const teeth = Uint8Array.from([0, 11, 11, 12, 0, 12, 0, 0, 101]);
  const m = (v: number) => new Uint8Array(9).fill(v);

  it('single teeth take the place of the jaw’s teeth in one piece; the jaws stay', () => {
    const owns = (c: number) => c === 3 || (isTeethModelClass(c) && jawOfClass(c) !== 'lower');
    const r = mergeAi({ cls: jaws, margin: m(9) }, { cls: teeth, margin: m(7) }, owns);
    expect([...r.cls]).toEqual([1, 11, 11, 12, 0, 12, 4, 2, 101]); // (the lower teeth were not in this run)
    expect([...r.margin]).toEqual([9, 7, 7, 7, 7, 7, 9, 9, 7]);
    expect(r.counts[11]).toBe(2);
  });

  it('a later run for the jaws keeps the single teeth', () => {
    const r = mergeAi({ cls: teeth, margin: m(7) }, { cls: jaws, margin: m(9) }, (c) => c >= 1 && c <= 5, isTeethModelClass);
    expect([...r.cls]).toEqual([1, 11, 11, 12, 3, 12, 4, 2, 101]);
  });

  it('a jaw’s single teeth and crowns count as its teeth in one piece (alignment, export)', () => {
    const vol = new Volume(N, [0.5, 0.5, 0.5], new Int16Array(40 ** 3), { source: '' });
    const seg = new Segmentation();
    seg.reset(vol);
    const cls = new Uint8Array(40 ** 3);
    block(cls, 16, [10, 10, 10], [15, 15, 20]);
    block(cls, 17, [16, 10, 10], [22, 15, 20]);
    block(cls, CROWNS_UPPER, [10, 10, 7], [15, 15, 9]);
    block(cls, 46, [10, 10, 30], [15, 15, 36]);
    seg.setAi({ model: 't', created: '', nx: 40, ny: 40, nz: 40, gs: [0.5, 0.5, 0.5], cls, margin: new Uint8Array(40 ** 3).fill(80), toWorld: null });
    for (const c of [16, 17, CROWNS_UPPER, 46]) seg.addSegment(`c${c}`)!.ai = { cls: c, model: 't' };
    seg.rebuild();
    const up = seg.jawTeeth('upper')!;
    expect(up.ai!.cls).toBe(3);
    expect(up.voxels).toBe(6 * 6 * 11 + 7 * 6 * 11 + 6 * 6 * 3);
    const g = seg.segmentField(up, 1)!;
    // no wall between the two teeth, nor between the tooth and its crown
    const f = (x: number, y: number, z: number) => g.s[Math.round((x - g.origin[0]) / g.step[0]) + g.nx * (Math.round((y - g.origin[1]) / g.step[1]) + g.ny * Math.round((z - g.origin[2]) / g.step[2]))];
    for (const p of [[7.5, 6, 7], [8, 6, 7], [6, 6, 4.5], [6, 6, 5]]) expect(f(p[0], p[1], p[2])).toBeGreaterThan(0);
    expect(f(4.5, 6, 7)).toBeLessThan(0);
    expect(seg.jawTeeth('lower')!.voxels).toBe(6 * 6 * 7);
  });
});
