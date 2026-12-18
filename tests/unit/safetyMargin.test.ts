// The safety margin round implants: the zone's shape, when two implants' margins overlap, a tooth
// root or a nerve inside a zone, and the setting kept in the browser.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImplant } from '../../src/implant';
import type { Vec3 } from '../../src/math';
import { LabelSource, SAFETY_DEFAULT, clampMargin, implantGap, loadSafety, nerveLimit, rootInZone, safetyConflicts, safetyText, saveSafety, zoneOf } from '../../src/safety';

/** An implant standing upright (platform up), its platform centre at (x, y, 0). */
function upright(x: number, y: number, d = 4, length = 10) {
  const imp = createImplant([x, y, -length / 2], [0, 0, -1], d, length);
  return imp;
}

const noLabels: LabelSource = { segments: [], labels: null, gs: [0.3, 0.3, 0.3], labelAt: () => 0 };

describe('the safety margin', () => {
  it('a zone: the body widened by the margin, from the platform to the margin past the apex', () => {
    const imp = upright(0, 0, 4, 10);
    imp.apicalDiameter = 3;
    const z = zoneOf(imp, 1.5);
    expect(z.r0).toBeCloseTo(2 + 1.5, 9);
    expect(z.r1).toBeCloseTo(1.5 + 1.5, 9);
    expect(2 * z.half).toBeCloseTo(11.5, 9);
    // starts at the platform (z = 0), ends 1.5 mm below the apex (z = -11.5)
    expect(z.center[2] + z.half * z.axis[2]).toBeCloseTo(-11.5, 9);
    expect(z.center[2] - z.half * z.axis[2]).toBeCloseTo(0, 9);
  });

  it('two implants: flagged when they stand closer than twice the margin (their margins overlap)', () => {
    const a = upright(0, 0), b = upright(6.9, 0), c = upright(7.1, 0), p = upright(4.5, 0);
    p.pin = { depth: 8 };
    expect(implantGap(a, b)).toBeCloseTo(2.9, 6);
    // 2.9 mm < 3 mm: both flagged, each naming the other
    const hit = safetyConflicts([a, b], noLabels, a, 1.5);
    expect(hit).toHaveLength(1);
    expect(hit[0].kind).toBe('implant');
    expect(hit[0].with).toBe(`implant ${b.name}`);
    expect(hit[0].d).toBeCloseTo(2.9, 6);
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
