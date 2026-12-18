// The safety margin round implants: the zone's shape (a true offset of the implant's outline, a
// library implant's included), when two implants' margins overlap, a tooth root or a nerve inside a
// zone, and the setting kept in the browser.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImplant } from '../../src/implant';
import type { Vec3 } from '../../src/math';
import type { LibMesh } from '../../src/implantLibrary';
import {
  LabelSource,
  SAFETY_DEFAULT,
  clampMargin,
  implantGap,
  loadSafety,
  meshProfile,
  nerveLimit,
  profileAt,
  profileEnd,
  rootInZone,
  safetyConflicts,
  safetyText,
  saveSafety,
  zoneMesh,
  zoneOf,
} from '../../src/safety';

/** An implant standing upright (platform up), its platform centre at (x, y, 0). */
function upright(x: number, y: number, d = 4, length = 10) {
  const imp = createImplant([x, y, -length / 2], [0, 0, -1], d, length);
  return imp;
}

const noLabels: LabelSource = { segments: [], labels: null, gs: [0.3, 0.3, 0.3], labelAt: () => 0 };

describe('the safety margin', () => {
  it('a zone: every point within the margin of the body – the taper followed, the ends rounded', () => {
    const imp = upright(0, 0, 4, 10);
    imp.apicalDiameter = 3;
    const z = zoneOf(imp, 1.5);
    // from 1.5 mm above the platform to 1.5 mm past the apex
    expect(z.zone.h0).toBeCloseTo(-1.5, 9);
    expect(profileEnd(z.zone)).toBeCloseTo(11.5, 9);
    // its ends flat at the body's radius, rounded into its sides
    expect(profileAt(z.zone, -1.5)).toBeCloseTo(2, 3);
    expect(profileAt(z.zone, -0.5)).toBeCloseTo(2 + Math.sqrt(2), 2);
    expect(profileAt(z.zone, 11.5)).toBeCloseTo(1.5, 3);
    expect(profileAt(z.zone, 10.5)).toBeCloseTo(1.5 + Math.sqrt(2), 2);
    // along the taper: the margin across the sloping side (a little more than 1.5 mm radially)
    expect(profileAt(z.zone, 5)).toBeCloseTo(1.75 + 1.5 * Math.hypot(1, 0.05), 3);
    // against exact distances to the body (its outline: a trapezoid in the h–radius half-plane)
    const seg = (h: number, r: number, h0: number, r0: number, h1: number, r1: number) => {
      const dh = h1 - h0, dr = r1 - r0;
      const t = Math.max(0, Math.min(1, ((h - h0) * dh + (r - r0) * dr) / (dh * dh + dr * dr)));
      return Math.hypot(h - h0 - t * dh, r - r0 - t * dr);
    };
    const dist = (h: number, r: number) => {
      if (h >= 0 && h <= 10 && r <= 2 - 0.05 * h) return 0;
      return Math.min(seg(h, r, 0, 0, 0, 2), seg(h, r, 0, 2, 10, 1.5), seg(h, r, 10, 1.5, 10, 0));
    };
    let checked = 0;
    for (let h = -2; h <= 12; h += 0.137)
      for (let r = 0; r <= 4; r += 0.0913) {
        const d = dist(h, r);
        if (Math.abs(d - 1.5) < 0.01) continue;
        const inside = h >= z.zone.h0 && h <= profileEnd(z.zone) && r <= profileAt(z.zone, h);
        expect(inside).toBe(d < 1.5);
        checked++;
      }
    expect(checked).toBeGreaterThan(4000);
  });

  it("a library implant's zone follows its mesh: a wider collar above the platform", () => {
    // mesh z points from the apex to the platform: a Ø4 body 10 mm long below z = 0, a Ø5 collar 1 mm above it
    const m = ringsMesh([
      [-10, 2],
      [0, 2],
      [0, 2.5],
      [1, 2.5],
    ]);
    const p = meshProfile(m);
    expect(p.h0).toBeCloseTo(-1, 6);
    expect(profileEnd(p)).toBeCloseTo(10, 6);
    expect(profileAt(p, -0.5)).toBeCloseTo(2.5, 6);
    expect(profileAt(p, 5)).toBeCloseTo(2, 6);
    const imp = upright(0, 0, 4, 10);
    const z = zoneOf(imp, 1.5, p);
    expect(z.zone.h0).toBeCloseTo(-2.5, 6);
    expect(profileAt(z.zone, -2.5)).toBeCloseTo(2.5, 3);
    // just below the collar: its rounded edge reaches further than the body's side
    expect(profileAt(z.zone, 0.5)).toBeCloseTo(2.5 + Math.sqrt(2), 2);
    expect(profileAt(z.zone, 5)).toBeCloseTo(3.5, 3);
    // a mesh of long facets (two rings only) still gives every height its radius
    const sparse = meshProfile(ringsMesh([[-10, 2], [0, 2]]));
    for (let h = 0; h <= 10; h += 0.5) expect(profileAt(sparse, h)).toBeCloseTo(2, 6);
    // two such implants: their collars, not their bodies, come closest
    const a = upright(0, 0), b = upright(6.9, 0);
    expect(implantGap(a, b)).toBeCloseTo(2.9, 3);
    expect(implantGap(a, b, p, p)).toBeCloseTo(1.9, 3);
    const both = safetyConflicts([a, b], noLabels, a, 1.2, [], () => p);
    expect(both.map((c) => c.kind)).toEqual(['implant']);
    expect(safetyConflicts([a, b], noLabels, a, 1.2)).toEqual([]);
  });

  it('the zone as a mesh: closed, on its outline', () => {
    const imp = upright(0, 0, 4, 10);
    const z = zoneOf(imp, 1.5);
    const m = zoneMesh(z, 32);
    expect(m.idx.length % 3).toBe(0);
    expect(Math.max(...m.idx)).toBe(m.pos.length / 3 - 1);
    // every edge shared by two triangles: closed
    const edges = new Map<string, number>();
    for (let t = 0; t < m.idx.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const i = m.idx[t + k], j = m.idx[t + ((k + 1) % 3)];
        const key = i < j ? `${i},${j}` : `${j},${i}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    expect([...edges.values()].every((n) => n === 2)).toBe(true);
    // each vertex of the sides at its height's zone radius
    for (let v = 0; v < m.pos.length / 3 - 2; v += 7) {
      const h = -m.pos[v * 3 + 2];
      expect(Math.hypot(m.pos[v * 3], m.pos[v * 3 + 1])).toBeCloseTo(profileAt(z.zone, h), 3);
    }
  });

  it('two implants: flagged when they stand closer than twice the margin (their margins overlap)', () => {
    const a = upright(0, 0), b = upright(6.9, 0), c = upright(7.1, 0), p = upright(4.5, 0);
    p.pin = { depth: 8 };
    expect(implantGap(a, b)).toBeCloseTo(2.9, 3);
    // 2.9 mm < 3 mm: both flagged, each naming the other
    const hit = safetyConflicts([a, b], noLabels, a, 1.5);
    expect(hit).toHaveLength(1);
    expect(hit[0].kind).toBe('implant');
    expect(hit[0].with).toBe(`implant ${b.name}`);
    expect(hit[0].d).toBeCloseTo(2.9, 3);
    expect(safetyConflicts([a, b], noLabels, b, 1.5)).toHaveLength(1);
    // 3.1 mm: clear; anchor pins have no margin and are not counted
    expect(safetyConflicts([a, c, p], noLabels, a, 1.5)).toEqual([]);
    expect(safetyConflicts([a, c, p], noLabels, p, 1.5)).toEqual([]);
    // a larger margin flags it
    expect(safetyConflicts([a, c], noLabels, a, 2)).toHaveLength(1);
    expect(safetyText(hit, 1.5)).toBe(`2.9 mm from implant ${b.name}: closer than 3.0 mm (the two safety margins overlap).`);
  });

  it('tilted implants converging at their apices', () => {
    const a = upright(0, 0);
    const b = createImplant([0, 0, 0], [0, 0, -1], 4, 10);
    // b's platform 9 mm away, its axis tilted towards a: apices 4.5 mm apart (axis to axis)
    const ax: Vec3 = [-4.5 / Math.hypot(4.5, 10), 0, -10 / Math.hypot(4.5, 10)];
    b.axis = ax;
    b.center = [9 + (ax[0] * 10) / 2, 0, (ax[2] * 10) / 2];
    // at the apex: 9 - 10 * 4.5 / |(4.5, 10)| ... closest axis distance less than at the platform
    const g = implantGap(a, b);
    expect(g).toBeLessThan(9 - 4);
    expect(safetyConflicts([a, b], noLabels, a, 1.5).length).toBe(g < 3 ? 1 : 0);
  });

  it('a tooth root inside the zone, and one just outside it', () => {
    const imp = upright(0, 0, 4, 10);
    // a "Teeth" segment: everything with x >= x0
    const teeth = (x0: number): LabelSource => ({
      segments: [{ id: 7, name: 'Teeth', voxels: 1000 }],
      labels: new Uint8Array(1),
      gs: [0.3, 0.3, 0.3],
      labelAt: (x) => (x >= x0 ? 7 : 0),
    });
    expect(rootInZone(teeth(3.3), zoneOf(imp, 1.5))).toBe('Teeth');
    expect(rootInZone(teeth(3.7), zoneOf(imp, 1.5))).toBeNull();
    const hit = safetyConflicts([imp], teeth(3.3), imp, 1.5);
    expect(hit.map((h) => h.kind)).toEqual(['root']);
    expect(safetyText(hit, 1.5)).toBe('A tooth root lies within the 1.5 mm safety margin (Teeth).');
    // a segment not named as teeth does not count
    const other: LabelSource = { ...teeth(0), segments: [{ id: 7, name: 'Mandible', voxels: 1000 }] };
    expect(rootInZone(other, zoneOf(imp, 1.5))).toBeNull();
    // the ends are rounded: a root 1.2 mm past the apex and 3 mm off the axis lies outside it,
    // one 1 mm above the platform inside it
    const at = (f: (x: number, z: number) => boolean): LabelSource => ({ ...teeth(0), labelAt: (x, _y, z) => (f(x, z) ? 7 : 0) });
    expect(rootInZone(at((x, z) => x >= 3 && z <= -11.2), zoneOf(imp, 1.5))).toBeNull();
    expect(rootInZone(at((x, z) => x >= 2.2 && z <= -11.2), zoneOf(imp, 1.5))).toBe('Teeth');
    expect(rootInZone(at((_x, z) => z >= 1), zoneOf(imp, 1.5))).toBe('Teeth');
  });

  it('a nerve closer than the margin is flagged; the nerve warning widens with the margin', () => {
    const imp = upright(0, 0);
    const hit = safetyConflicts([imp], noLabels, imp, 1.5, [{ name: 'Right IAN', d: 1.2 }, { name: 'Left IAN', d: 1.6 }]);
    expect(hit).toEqual([{ kind: 'nerve', with: 'the nerve Right IAN', d: 1.2 }]);
    expect(safetyText(hit, 1.5)).toBe('1.2 mm from the nerve Right IAN: inside the 1.5 mm safety margin.');
    // touching (or inside): told so
    const touch = safetyConflicts([imp], noLabels, imp, 1.5, [{ name: 'Right IAN', d: -0.3 }]);
    expect(safetyText(touch, 1.5)).toBe('Touches the nerve Right IAN: inside the 1.5 mm safety margin.');
    // a wider margin reaches further
    expect(safetyConflicts([imp], noLabels, imp, 2, [{ name: 'Left IAN', d: 1.6 }])).toHaveLength(1);
    // the nerve warning: 2 mm, or the margin while it is on and wider
    expect(nerveLimit({ on: true, mm: 1.5 }, 2)).toBe(2);
    expect(nerveLimit({ on: true, mm: 3 }, 2)).toBe(3);
    expect(nerveLimit({ on: false, mm: 3 }, 2)).toBe(2);
  });

  describe('the setting', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    afterEach(() => store.clear());
    it('on, 1.5 mm at first; kept; out-of-range and broken values handled', () => {
      expect(SAFETY_DEFAULT).toEqual({ on: true, mm: 1.5 });
      expect(loadSafety()).toEqual({ on: true, mm: 1.5 });
      saveSafety({ on: false, mm: 2.25 });
      expect(loadSafety()).toEqual({ on: false, mm: 2.25 });
      store.set('qdp.safetyMargin', JSON.stringify({ on: true, mm: 99 }));
      expect(loadSafety().mm).toBe(10);
      store.set('qdp.safetyMargin', '{broken');
      expect(loadSafety()).toEqual({ on: true, mm: 1.5 });
      expect(clampMargin(-1)).toBe(0.1);
      expect(clampMargin(1.234)).toBe(1.23);
    });
  });
});

/** A closed mesh turned round the z axis through rings [z, radius] (32 around), the ends capped. */
function ringsMesh(rings: [number, number][], n = 32): LibMesh {
  const pos: number[] = [];
  for (const [z, r] of rings) for (let k = 0; k < n; k++) pos.push(r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n), z);
  const top = pos.length / 3;
  pos.push(0, 0, rings[0][0], 0, 0, rings[rings.length - 1][0]);
  const idx: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < n; k++) {
      const a = i * n + k, b = i * n + ((k + 1) % n);
      idx.push(a, b, b + n, a, b + n, a + n);
    }
  const last = (rings.length - 1) * n;
  for (let k = 0; k < n; k++) idx.push(top, (k + 1) % n, k, top + 1, last + k, last + ((k + 1) % n));
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}
