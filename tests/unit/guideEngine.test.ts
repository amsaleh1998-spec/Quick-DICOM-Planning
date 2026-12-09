// The guide engine on made-up geometry: a gum plane with a bulging tooth (undercuts below its widest
// point). The passive model blocks out the undercuts and moves the surface out by the offset; the
// guide's fitting surface lies on it, the guide never enters it, the bore is a true cylinder.
import { describe, expect, it } from 'vitest';
import { NONE, cover, dilate, emptyTerrain, pathFrame, rasterize, terrainAt, toFrame, undercutDepth } from '../../src/guide/engine/terrain';
import { buildGuide, polygonDistance } from '../../src/guide/engine/field';
import type { Vec3 } from '../../src/math';

/** A gum plane (z = 0, 30 × 30 mm) and a sphere of radius 4 centred at (0, 0, 2.5) – its lower part an undercut. */
function scan(): { pos: Float32Array; idx: Uint32Array } {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = 60;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push(-15 + (30 * i) / n, -15 + (30 * j) / n, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = i + j * (n + 1);
      idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  const base = pos.length / 3;
  const st = 48, sl = 96;
  for (let t = 0; t <= st; t++)
    for (let p = 0; p < sl; p++) {
      const th = (Math.PI * t) / st, ph = (2 * Math.PI * p) / sl;
      pos.push(4 * Math.sin(th) * Math.cos(ph), 4 * Math.sin(th) * Math.sin(ph), 2.5 + 4 * Math.cos(th));
    }
  for (let t = 0; t < st; t++)
    for (let p = 0; p < sl; p++) {
      const a = base + t * sl + p, b = base + t * sl + ((p + 1) % sl);
      idx.push(a, a + sl, b, b, a + sl, b + sl);
    }
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

function closedAndOriented(idx: Uint32Array): boolean {
  const e = new Map<string, number>();
  for (let i = 0; i < idx.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const k = `${idx[i + j]},${idx[i + ((j + 1) % 3)]}`;
      e.set(k, (e.get(k) ?? 0) + 1);
    }
  for (const [k, n] of e) {
    const [a, b] = k.split(',');
    if (n !== 1 || e.get(`${b},${a}`) !== 1) return false;
  }
  return true;
}

describe('the passive model', () => {
  const s = scan();
  const fr = pathFrame([0, 0, -1]); // the guide comes down onto the jaw
  const H = rasterize(emptyTerrain(-15, -15, 15, 15, 0.2), s.pos, s.idx, fr);
  const lift = cover(H, s.pos, s.idx, fr);
  it('blocks out the undercuts along the path, covering the scan everywhere', () => {
    // on top of the tooth: its top; the gum: flat
    const at = (x: number, y: number) => terrainAt(H, toFrame(fr, [x, y, 0])[0], toFrame(fr, [x, y, 0])[1]);
    expect(at(0, 0)).toBeCloseTo(6.5, 2);
    expect(at(10, 10)).toBeCloseTo(0, 5);
    // between the grid's nodes too: no point of the scan above the terrain (the steep wall needed a lift)
    let above = 0;
    for (let i = 0; i < s.pos.length; i += 3) {
      const q = toFrame(fr, s.pos, i);
      const T = terrainAt(H, q[0], q[1]);
      if (T !== NONE) above = Math.max(above, q[2] - T);
    }
    expect(above).toBeLessThan(1e-4);
    expect(lift).toBeGreaterThan(0.05);
    expect(at(3.9, 0)).toBeGreaterThanOrEqual(2.5 + Math.sqrt(16 - 3.9 * 3.9) - 0.01);
    // the sphere's lower half lies under the blockout: in an undercut
    const depth = undercutDepth(H, s.pos, fr);
    let under = 0, lowerHalf = 0;
    for (let i = 0; i < depth.length; i++) {
      const z = s.pos[i * 3 + 2], r = Math.hypot(s.pos[i * 3], s.pos[i * 3 + 1]);
      if (r < 3.8 && r > 0.5 && z < 2.3 && z > 0.1) {
        lowerHalf++;
        if (depth[i] > 0.05) under++;
      }
    }
    expect(under).toBe(lowerHalf);
    expect(lowerHalf).toBeGreaterThan(100);
  });
  it('moves the surface out by the offset (a ball rolled over it)', () => {
    const P = dilate(H, 0.3);
    const at = (x: number, y: number) => terrainAt(P, toFrame(fr, [x, y, 0])[0], toFrame(fr, [x, y, 0])[1]);
    expect(at(0, 0)).toBeCloseTo(6.8, 2);
    expect(at(10, 10)).toBeCloseTo(0.3, 5);
    // just outside the tooth's widest point: the wall moved out by 0.3 mm
    expect(at(4.2, 0)).toBeGreaterThan(2.4);
    expect(at(4.4, 0)).toBeLessThan(1);
  });
});

describe('a shell guide', () => {
  const s = scan();
  const fr = pathFrame([0, 0, -1]);
  const h = 0.2;
  const H = rasterize(emptyTerrain(-15, -15, 15, 15, h), s.pos, s.idx, fr);
  cover(H, s.pos, s.idx, fr);
  const P = dilate(H, 0.1);
  // a tube at (8, 0), tilted 10°, 5 mm above the gum, bore Ø 2.2
  const tilt = (10 * Math.PI) / 180;
  const d: Vec3 = [Math.sin(tilt), 0, Math.cos(tilt)];
  const a: Vec3 = [8, 0, 3];
  const margin: [number, number, number][] = [
    [-9, -7],
    [12, -7],
    [12, 7],
    [-9, 7],
  // (no level of their own: the shell's border is at the model's height there)
  ].map(([x, y]): [number, number, number] => [...(toFrame(fr, [x, y, 0]).slice(0, 2) as [number, number]), Number.NaN]);
  it('fits the passive model, never enters it, keeps a true bore, one closed piece', async () => {
    const t0 = performance.now();
    const g = await buildGuide(
      { kind: 'shell', h, contact: null, contactThickness: 0, margin, thickness: 2, bars: [], windows: null, tubes: [{ a, d, h: 5, r: 2.5 }], bores: [{ a, d, r: 1.1 }], strokes: [] },
      fr,
      P,
    );
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(20_000);
    expect(closedAndOriented(g.idx)).toBe(true);
    expect(g.components).toBe(1);
    // every vertex outside (or on) the passive model; the fitting surface on it
    let worst = 0, fitting = 0, entered = 0;
    for (let i = 0; i < g.tag.length; i++) {
      const q = toFrame(fr, g.pos, i * 3);
      const Hp = terrainAt(P, q[0], q[1]);
      if (Hp === NONE) continue;
      if (q[2] < Hp - 1e-3) entered++;
      if (g.tag[i] === 1) {
        fitting++;
        worst = Math.max(worst, Math.abs(q[2] - Hp));
      }
    }
    expect(entered).toBe(0);
    expect(fitting).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(0.05);
    // the bore: every bore vertex at 1.1 mm from the planned axis
    let rErr = 0, nb = 0;
    const pts: Vec3[] = [];
    for (let i = 0; i < g.tag.length; i++) {
      if (g.tag[i] !== 2) continue;
      const p: Vec3 = [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]];
      const q = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
      const t = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
      const r = Math.hypot(q[0] - t * d[0], q[1] - t * d[1], q[2] - t * d[2]);
      rErr = Math.max(rErr, Math.abs(r - 1.1));
      pts.push(p);
      nb++;
    }
    expect(nb).toBeGreaterThan(100);
    expect(rErr).toBeLessThan(0.02 / 2);
    // nothing of the guide inside the bore
    let inBore = 0;
    for (let i = 0; i < g.tag.length; i++) {
      const q = [g.pos[i * 3] - a[0], g.pos[i * 3 + 1] - a[1], g.pos[i * 3 + 2] - a[2]];
      const t = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
      if (Math.hypot(q[0] - t * d[0], q[1] - t * d[1], q[2] - t * d[2]) < 1.1 - 1e-3) inBore++;
    }
    expect(inBore).toBe(0);
  }, 60_000);
});

describe('polygons', () => {
  it('signed distance', () => {
    const sq: [number, number][] = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ];
    expect(polygonDistance(sq, 2, 2)).toBeCloseTo(-2);
    expect(polygonDistance(sq, 6, 2)).toBeCloseTo(2);
  });
});

/** A tooth tilted 15° about y: a cylinder (r 3, 6 mm) with a flat top, standing on a gum plane. */
function tiltedTooth(): { pos: Float32Array; idx: Uint32Array } {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = 60;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push(-15 + (30 * i) / n, -15 + (30 * j) / n, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = i + j * (n + 1);
      idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  const t = (15 * Math.PI) / 180;
  const ax: Vec3 = [Math.sin(t), 0, Math.cos(t)], e1: Vec3 = [Math.cos(t), 0, -Math.sin(t)], e2: Vec3 = [0, 1, 0];
  const at = (h: number, r: number, a: number) => [0, 1, 2].map((k) => ax[k] * h + r * (Math.cos(a) * e1[k] + Math.sin(a) * e2[k]));
  const base = pos.length / 3, sl = 96, st = 24;
  for (let k = 0; k <= st; k++) for (let p = 0; p < sl; p++) pos.push(...at(-1 + (7 * k) / st, 3, (2 * Math.PI * p) / sl));
  for (let k = 0; k < st; k++)
    for (let p = 0; p < sl; p++) {
      const a = base + k * sl + p, b = base + k * sl + ((p + 1) % sl);
      idx.push(a, b, a + sl, b, b + sl, a + sl);
    }
  const c = pos.length / 3;
  pos.push(...at(6, 0, 0));
  const top = base + st * sl;
  for (let p = 0; p < sl; p++) idx.push(c, top + p, top + ((p + 1) % sl));
  return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx) };
}

describe('passive model and path of insertion', () => {
  it('a tilted tooth: straight down leaves an undercut on one side; the suggestion follows the tooth', async () => {
    const { passiveModel, suggestPath } = await import('../../src/guide/engine/passive');
    const s = tiltedTooth();
    const sug = suggestPath(s.pos, s.idx, [0, 0, -1], null);
    expect(sug.startArea).toBeGreaterThan(20);
    expect(sug.area).toBeLessThan(sug.startArea / 3);
    // towards the tooth's axis (tilted towards +x): the guide comes down along -axis
    const tilt = (Math.acos(Math.min(1, -sug.path[2])) * 180) / Math.PI;
    expect(tilt).toBeGreaterThan(9);
    expect(tilt).toBeLessThan(21);
    expect(sug.path[0]).toBeLessThan(0);
    // the passive model: built, shown, its undercuts marked
    const pm = passiveModel({ pos: s.pos, idx: s.idx, path: [0, 0, -1], offset: 0.1, h: 0.25, region: null });
    expect(pm.mesh.idx.length).toBeGreaterThan(1000);
    expect(pm.undercutArea).toBeCloseTo(sug.startArea, -1);
    expect(pm.undercutTris.reduce((a, b) => a + b, 0)).toBeGreaterThan(50);
    const along = passiveModel({ pos: s.pos, idx: s.idx, path: sug.path, offset: 0.1, h: 0.25, region: null });
    expect(along.undercutArea).toBeLessThan(pm.undercutArea / 3);
  }, 60_000);

  it('the same undercuts when the triangles of the scan are wound the other way round (some exports)', async () => {
    const { passiveModel, suggestPath } = await import('../../src/guide/engine/passive');
    const s = tiltedTooth();
    const flipped = Uint32Array.from(s.idx);
    for (let k = 0; k < flipped.length; k += 3) [flipped[k + 1], flipped[k + 2]] = [flipped[k + 2], flipped[k + 1]];
    const a = passiveModel({ pos: s.pos, idx: s.idx, path: [0, 0, -1], offset: 0.1, h: 0.25, region: null });
    const b = passiveModel({ pos: s.pos, idx: flipped, path: [0, 0, -1], offset: 0.1, h: 0.25, region: null });
    expect(b.undercutArea).toBeCloseTo(a.undercutArea, 6);
    expect(Array.from(b.undercutTris)).toEqual(Array.from(a.undercutTris));
    const sa = suggestPath(s.pos, s.idx, [0, 0, -1], null), sb = suggestPath(s.pos, flipped, [0, 0, -1], null);
    expect(sb.path).toEqual(sa.path);
  }, 60_000);
  it('a scan with a hole beside a tooth: the closed gap never dips under the scan; the model is closed down below it', async () => {
    const { passiveModel } = await import('../../src/guide/engine/passive');
    // the gum torn open next to the tooth (scans often miss the gum by a steep crown)
    const t = scan();
    const kept: number[] = [];
    for (let k = 0; k < t.idx.length; k += 3) {
      const c = [0, 1, 2].map((j) => t.pos[t.idx[k + j] * 3]), cy = [0, 1, 2].map((j) => t.pos[t.idx[k + j] * 3 + 1]);
      const cz = [0, 1, 2].map((j) => t.pos[t.idx[k + j] * 3 + 2]);
      const x = (c[0] + c[1] + c[2]) / 3, y = (cy[0] + cy[1] + cy[2]) / 3;
      if (cz.every((z) => z === 0) && x > 3.4 && x < 4.6 && Math.abs(y) < 2) continue;
      kept.push(t.idx[k], t.idx[k + 1], t.idx[k + 2]);
    }
    const idx = Uint32Array.from(kept);
    const pm = passiveModel({ pos: t.pos, idx, path: [0, 0, -1], offset: 0.1, h: 0.2, region: null });
    let above = 0;
    for (let i = 0; i < t.pos.length; i += 3) {
      const q = toFrame(pm.frame, t.pos, i);
      const T = terrainAt(pm.Hp, q[0], q[1]);
      if (T !== NONE) above = Math.max(above, q[2] - T);
    }
    expect(above).toBeLessThan(1e-4);
    // the mesh: a closed solid, consistently wound – down to a flat base under the scan's lowest point
    expect(closedAndOriented(pm.mesh.idx)).toBe(true);
    const w = (v: number) => toFrame(pm.frame, pm.mesh.pos, v * 3)[2];
    let lo = Infinity;
    for (let v = 0; v < pm.mesh.pos.length / 3; v++) lo = Math.min(lo, w(v));
    // (the tooth's ball reaches 1.5 mm under the gum)
    expect(lo).toBeCloseTo(-1.5 - 0.5, 4);
  }, 60_000);
});

